import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { and, count, desc, eq, ne } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { recordings, type Recording } from "@gsm2sip-telephony/database";
import {
  clampLimit,
  clampOffset,
  pageEnvelope,
} from "../../common/utils/pagination.js";
import { AppConfig } from "../../config/configuration.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { AccountsService } from "../accounts/accounts.service.js";
import { AriClient } from "../ari/ari.client.js";
import { CallbacksService } from "../callbacks/callbacks.service.js";
import type { CallbackMethod } from "../callbacks/callback-types.js";
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from "../storage/storage.service.js";
import {
  ListRecordingsQueryDto,
  StartRecordingDto,
} from "./dto/recordings.dto.js";
import { recordingStorageKey, wavDurationMs } from "./recording-file.js";
import { toRecordingObject, type RecordingObject } from "./recording-object.js";

export interface StartRecordingInput {
  accountId: string;
  callUuid: string;
  bridgeId: string;
  applicationId: string | null;
  fromNumber: string;
  toNumber: string;
  dto: StartRecordingDto;
  action?: string;
  actionMethod?: CallbackMethod;
}

const DEFAULT_TIME_LIMIT_S = 60;

@Injectable()
export class RecordingsService {
  private readonly log = new Logger(RecordingsService.name);
  private readonly prefix: string;
  private readonly urlTtl: number;
  private readonly dir: string;
  private readonly publicUrl: string;
  /** A row is completed at most once per process (event + sweeper can race). */
  private readonly inFlight = new Set<string>();

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly ari: AriClient,
    private readonly accounts: AccountsService,
    private readonly callbacks: CallbacksService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.prefix = config.getOrThrow("storage.recordingsPrefix", {
      infer: true,
    });
    this.urlTtl = config.getOrThrow("storage.urlTtlSeconds", { infer: true });
    this.dir = config.getOrThrow("recording.dir", { infer: true });
    this.publicUrl = config.getOrThrow("recording.publicUrl", { infer: true });
  }

  /** The stable, authenticated media URL clients see as `recording_url`. */
  recordingUrl(id: string): string {
    return `${this.publicUrl}/v1/recordings/${id}/stream`;
  }

  // ------------------------------------------------------------ lifecycle

  async start(input: StartRecordingInput): Promise<Recording> {
    if (!this.storage.configured)
      throw new ServiceUnavailableException(
        "recording storage is not configured (S3_BUCKET)",
      );
    if (input.dto.recordChannelType === "stereo")
      throw new BadRequestException(
        "recordChannelType=stereo is not supported yet",
      );

    const id = randomUUID();
    const [row] = await this.db
      .insert(recordings)
      .values({
        id,
        accountId: input.accountId,
        callUuid: input.callUuid,
        applicationId: input.applicationId,
        asteriskName: id,
        fileFormat: input.dto.fileFormat ?? "wav",
        channelType: "mono",
        fromNumber: input.fromNumber,
        toNumber: input.toNumber,
        status: "recording",
        callbackUrl: input.dto.callbackUrl ?? null,
        callbackMethod: input.dto.callbackMethod ?? "POST",
        startMs: Date.now(),
      })
      .returning();

    try {
      // Asterisk records WAV; the file is uploaded as-is after completion.
      await this.ari.startBridgeRecording(input.bridgeId, {
        name: id,
        format: "wav",
        maxDurationSeconds: input.dto.timeLimit ?? DEFAULT_TIME_LIMIT_S,
      });
    } catch (e) {
      const reason = (e as Error).message;
      await this.db
        .update(recordings)
        .set({
          status: "failed",
          error: reason.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(recordings.id, id));
      throw new BadGatewayException(`could not start recording: ${reason}`);
    }
    if (input.action)
      await this.notifyActionStart(row, input.action, input.actionMethod);
    return row;
  }

  /** Stop every live recording of a call; completion then runs as usual. */
  async stopAllForCall(callUuid: string): Promise<void> {
    const rows = await this.db
      .select()
      .from(recordings)
      .where(
        and(
          eq(recordings.callUuid, callUuid),
          eq(recordings.status, "recording"),
        ),
      );
    for (const row of rows)
      await this.ari
        .stopLiveRecording(row.asteriskName)
        .catch((e) =>
          this.log.warn(`stop ${row.id} failed: ${(e as Error).message}`),
        );
  }

  /** ARI `RecordingFinished` for `name`. */
  async onFinished(name: string, eventDurationSeconds?: number): Promise<void> {
    const row = await this.findByAsteriskName(name);
    if (!row || row.status !== "recording") return;
    await this.complete(row, eventDurationSeconds);
  }

  /** ARI `RecordingFailed` for `name`. */
  async onFailed(name: string): Promise<void> {
    const row = await this.findByAsteriskName(name);
    if (!row || row.status !== "recording") return;
    const reason = "recording failed in Asterisk";
    const [updated] = await this.db
      .update(recordings)
      .set({ status: "failed", error: reason, updatedAt: new Date() })
      .where(and(eq(recordings.id, row.id), eq(recordings.status, "recording")))
      .returning();
    if (updated) await this.notify(updated, reason);
  }

  /**
   * Read the finished file, store it and close the row. Called by the ARI event
   * and by the sweeper (lost events / restart), so it must be safe twice.
   */
  async complete(row: Recording, eventDurationSeconds?: number): Promise<void> {
    if (this.inFlight.has(row.id)) return;
    this.inFlight.add(row.id);
    try {
      const file = await this.findFile(row.asteriskName);
      if (!file) throw new Error("recording file not found");
      const wav = await readFile(file);
      const durationMs =
        wavDurationMs(wav) ?? Math.round((eventDurationSeconds ?? 0) * 1000);
      if (durationMs <= 0) throw new Error("recording is empty");

      const key = recordingStorageKey(
        this.prefix,
        row.accountId,
        row.id,
        "wav",
      );
      await this.storage.put(key, wav, "audio/wav");

      const startMs = row.startMs ?? row.createdAt.getTime();
      const [updated] = await this.db
        .update(recordings)
        .set({
          status: "available",
          storageKey: key,
          fileSize: wav.length,
          durationMs,
          startMs,
          endMs: startMs + durationMs,
          error: null,
          updatedAt: new Date(),
        })
        .where(
          and(eq(recordings.id, row.id), eq(recordings.status, "recording")),
        )
        .returning();
      await unlink(file).catch(() => undefined);
      if (updated) await this.notify(updated);
    } catch (e) {
      const reason = (e as Error).message;
      this.log.error(`recording ${row.id} failed: ${reason}`);
      const [updated] = await this.db
        .update(recordings)
        .set({
          status: "failed",
          error: reason.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(
          and(eq(recordings.id, row.id), eq(recordings.status, "recording")),
        )
        .returning();
      if (updated) await this.notify(updated, reason);
    } finally {
      this.inFlight.delete(row.id);
    }
  }

  // ------------------------------------------------------------ queries

  async list(
    accountId: string,
    q: ListRecordingsQueryDto,
    limit?: number,
    offset?: number,
  ) {
    const take = clampLimit(limit);
    const skip = clampOffset(offset);
    const where = and(
      eq(recordings.accountId, accountId),
      ne(recordings.status, "deleted"),
      q.call_uuid ? eq(recordings.callUuid, q.call_uuid) : undefined,
      q.from_number ? eq(recordings.fromNumber, q.from_number) : undefined,
      q.to_number ? eq(recordings.toNumber, q.to_number) : undefined,
    );
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(recordings)
        .where(where)
        .orderBy(desc(recordings.createdAt), desc(recordings.id))
        .limit(take)
        .offset(skip),
      this.db.select({ total: count() }).from(recordings).where(where),
    ]);
    return pageEnvelope(
      "/v1/recordings",
      {
        call_uuid: q.call_uuid,
        from_number: q.from_number,
        to_number: q.to_number,
      },
      take,
      skip,
      Number(totals[0]?.total ?? 0),
      rows.map((row) => this.view(row)),
    );
  }

  async get(accountId: string, id: string): Promise<RecordingObject> {
    return this.view(await this.getRow(accountId, id));
  }

  async downloadUrl(accountId: string, id: string): Promise<string> {
    const row = await this.getRow(accountId, id);
    if (row.status !== "available" || !row.storageKey)
      throw new NotFoundException("recording is not available");
    return this.storage.downloadUrl(row.storageKey, this.urlTtl);
  }

  async remove(accountId: string, id: string): Promise<void> {
    const row = await this.getRow(accountId, id);
    if (row.storageKey) {
      try {
        await this.storage.delete(row.storageKey);
      } catch (e) {
        throw new BadGatewayException(
          `could not delete recording file: ${(e as Error).message}`,
        );
      }
    }
    await this.db
      .update(recordings)
      .set({ status: "deleted", storageKey: null, updatedAt: new Date() })
      .where(and(eq(recordings.id, id), eq(recordings.accountId, accountId)));
  }

  // ------------------------------------------------------------ internals

  private view(row: Recording): RecordingObject {
    return toRecordingObject(row, {
      recordingUrl:
        row.status === "available" ? this.recordingUrl(row.id) : null,
    });
  }

  private async getRow(accountId: string, id: string): Promise<Recording> {
    const [row] = await this.db
      .select()
      .from(recordings)
      .where(
        and(
          eq(recordings.id, id),
          eq(recordings.accountId, accountId),
          ne(recordings.status, "deleted"),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("recording not found");
    return row;
  }

  private async findByAsteriskName(
    name: string,
  ): Promise<Recording | undefined> {
    const [row] = await this.db
      .select()
      .from(recordings)
      .where(eq(recordings.asteriskName, name))
      .limit(1);
    return row;
  }

  /** Asterisk writes `<name>.wav`; tolerate a version that adds a suffix. */
  private async findFile(name: string): Promise<string | null> {
    for (const candidate of [`${name}.wav`, `${name}.WAV`]) {
      const path = join(this.dir, candidate);
      if (existsSync(path)) return path;
    }
    try {
      const match = (await readdir(this.dir)).find((f) => f.startsWith(name));
      return match ? join(this.dir, match) : null;
    } catch {
      return null;
    }
  }

  private async notifyActionStart(
    row: Recording,
    url: string,
    method?: CallbackMethod,
  ): Promise<void> {
    try {
      const secret = await this.accounts.callbackSecret(row.accountId);
      this.callbacks.notify(
        secret,
        { url, method: method ?? "POST" },
        {
          CallUUID: row.callUuid,
          RecordingID: row.id,
          RecordUrl: null,
          RecordingDuration: -1,
          RecordingDurationMs: -1,
          RecordingStartMs: -1,
          RecordingEndMs: -1,
        },
        "recording",
      );
    } catch (e) {
      this.log.warn(
        `recording action callback for ${row.id} failed: ${(e as Error).message}`,
      );
    }
  }

  /** Fire-and-forget Plivo-shaped completion callback. */
  private async notify(row: Recording, error?: string): Promise<void> {
    if (!row.callbackUrl) return;
    try {
      const secret = await this.accounts.callbackSecret(row.accountId);
      this.callbacks.notify(
        secret,
        {
          url: row.callbackUrl,
          method: (row.callbackMethod ?? "POST") as CallbackMethod,
        },
        {
          CallUUID: row.callUuid,
          RecordingID: row.id,
          RecordUrl:
            row.status === "available" ? this.recordingUrl(row.id) : null,
          RecordingDuration: Math.round((row.durationMs ?? 0) / 1000),
          RecordingDurationMs: row.durationMs ?? 0,
          RecordingStartMs: row.startMs ?? 0,
          RecordingEndMs: row.endMs ?? 0,
          Event: "Recording",
          ...(error ? { RecordingFailed: true, ErrorReason: error } : {}),
        },
        "recording",
      );
    } catch (e) {
      this.log.warn(
        `recording callback for ${row.id} failed: ${(e as Error).message}`,
      );
    }
  }
}
