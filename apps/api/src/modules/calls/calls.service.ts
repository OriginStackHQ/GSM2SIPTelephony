import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { randomUUID } from "crypto";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import {
  clampLimit,
  clampOffset,
  pageEnvelope,
} from "../../common/utils/pagination.js";
import { rethrowUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { calls, type CallStatus } from "@gsm2sip-telephony/database";
import { AccountsService } from "../accounts/accounts.service.js";
import { ApplicationsService } from "../applications/applications.service.js";
import { AriClient } from "../ari/ari.client.js";
import { findNumberWithGateway } from "../numbers/number-lookup.js";
import { CallLifecycleService, WATCHDOG_MS } from "./call-lifecycle.service.js";
import { CallMediaFactory } from "./call-media.js";
import { CallOriginationService } from "./call-origination.service.js";
import { CallSession, CallSessions } from "./call-sessions.js";
import { buildGsmDial } from "./dial-string.js";
import { CreateCallDto, TransferCallDto } from "./dto/calls.dto.js";
import { StartRecordingDto } from "../recordings/dto/recordings.dto.js";
import { RecordingsService } from "../recordings/recordings.service.js";

const RING_TIMEOUT_S = 45;
const RING_WATCHDOG_MS = (RING_TIMEOUT_S + 5) * 1000;
const LIVE_STATUSES: CallStatus[] = ["queued", "ringing", "in-progress"];

@Injectable()
export class CallsService {
  private readonly log = new Logger(CallsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly apps: ApplicationsService,
    private readonly ari: AriClient,
    private readonly sessions: CallSessions,
    private readonly life: CallLifecycleService,
    private readonly origination: CallOriginationService,
    private readonly mediaFactory: CallMediaFactory,
    private readonly accounts: AccountsService,
    private readonly recordings: RecordingsService,
  ) {}

  /**
   * PLAN §6.3. Dial the GSM leg through the chosen number; the call enters the Stasis app
   * once the remote party answers, and CallEventsService then attaches the application.
   */
  async create(accountId: string, dto: CreateCallDto) {
    // SIGTERM has begun: the HTTP server may still accept a request for a
    // moment, but a new call would be orphaned by the drain.
    if (this.sessions.isDraining())
      throw new ServiceUnavailableException("control API is shutting down");
    const row = await findNumberWithGateway(this.db, dto.fromNumber);
    if (!row || row.number.accountId !== accountId)
      throw new NotFoundException("number not found");
    const { number: num, gateway } = row;
    if (!num.enabled || !gateway.enabled)
      throw new ConflictException("number or its gateway is disabled");

    const media = this.mediaFactory.fromOutbound(
      dto,
      await this.accounts.callbackSecret(accountId),
    );
    const callUuid = randomUUID();
    await this.db
      .insert(calls)
      .values({
        uuid: callUuid,
        accountId,
        direction: "outbound",
        fromNumber: dto.fromNumber,
        toNumber: dto.toNumber,
        number: dto.fromNumber,
        gatewayId: num.gatewayId,
        status: "queued",
      })
      .returning()
      // calls_one_live_per_number: the number already has a non-terminal call.
      .catch((e) =>
        rethrowUniqueViolation(e, "number is already handling a call"),
      );

    const session: CallSession = {
      callUuid,
      direction: "outbound",
      gsmChannelId: `gsm-${callUuid}`,
      appChannelId: `app-${callUuid}`,
      media,
      gateway,
      fromNumber: dto.fromNumber,
      toNumber: dto.toNumber,
      answered: false,
      ended: false,
      // `fromOutbound()` already normalized the DTO's `key1=value1,...` form.
      extraHeaders: media.extraHeaders,
    };
    this.sessions.add(session);

    try {
      await this.ari.originate({
        endpoint: buildGsmDial(dto.toNumber, gateway.sipUser),
        app: this.ari.app,
        appArgs: `outbound,${callUuid}`,
        callerId: dto.fromNumber,
        timeout: RING_TIMEOUT_S,
        channelId: session.gsmChannelId,
        // The gateway answers 488 unless BOTH headers are present and +E.164 (CallOrchestrator.kt).
        variables: {
          "PJSIP_HEADER(add,X-GSM-From)": dto.fromNumber,
          "PJSIP_HEADER(add,X-GSM-To)": dto.toNumber,
        },
      });
    } catch (e) {
      await this.life.finalize(session, { cause: 38, source: "control" });
      throw new BadGatewayException(
        `could not originate: ${(e as Error).message}`,
      );
    }
    // Covers ARI builds that don't report a never-answered originated channel.
    // Arm it before markRinging(): a DB hiccup there must not leave the call
    // live without a watchdog.
    this.life.armWatchdog(session, RING_WATCHDOG_MS);
    // This gateway does not send a 180 for the originated leg, so alerting is
    // emitted as soon as Asterisk accepts the originate.
    await this.life.markRinging(session);
    return this.find(accountId, callUuid);
  }

  private async find(accountId: string, uuid: string) {
    const [call] = await this.db
      .select()
      .from(calls)
      .where(and(eq(calls.uuid, uuid), eq(calls.accountId, accountId)))
      .limit(1);
    if (!call) throw new NotFoundException("call not found");
    return call;
  }

  async get(accountId: string, uuid: string, opts: { live?: boolean } = {}) {
    const call = await this.find(accountId, uuid);
    const live = LIVE_STATUSES.includes(call.status);

    // Live vs CDR split: `?status=live` returns only active calls, while the
    // plain endpoint returns the finalized CDR. A live call has no CDR yet.
    if (opts.live && !live) throw new NotFoundException("call is not live");
    if (!opts.live && live) throw new NotFoundException("call has not ended");

    return call;
  }

  async list(
    accountId: string,
    status?: CallStatus | "live",
    limit?: number,
    offset?: number,
  ) {
    const take = clampLimit(limit);
    const skip = clampOffset(offset);
    const where = and(
      eq(calls.accountId, accountId),
      status === "live"
        ? inArray(calls.status, LIVE_STATUSES)
        : status
          ? eq(calls.status, status)
          : undefined,
    );
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(calls)
        .where(where)
        .orderBy(desc(calls.startedAt), desc(calls.uuid))
        .limit(take)
        .offset(skip),
      this.db.select({ total: count() }).from(calls).where(where),
    ]);
    return pageEnvelope(
      "/v1/calls",
      { status },
      take,
      skip,
      Number(totals[0]?.total ?? 0),
      rows,
    );
  }

  async hangup(accountId: string, uuid: string) {
    const call = await this.find(accountId, uuid);
    const session = this.sessions.get(uuid);
    if (!session || this.life.isTerminal(call.status))
      throw new ConflictException(`call is not live (status ${call.status})`);

    await this.life.finalize(session, { cause: 16, source: "api" });
  }

  /** Plivo-shaped "Record a Call": record the bridged call (both legs mixed). */
  async startRecording(
    accountId: string,
    uuid: string,
    dto: StartRecordingDto,
  ) {
    const call = await this.find(accountId, uuid);
    const session = this.sessions.get(uuid);
    if (!session || this.life.isTerminal(call.status))
      throw new ConflictException(`call is not live (status ${call.status})`);
    if (!session.bridgeId || !session.answered)
      throw new ConflictException("call is not bridged yet");

    const row = await this.recordings.start({
      accountId,
      callUuid: uuid,
      bridgeId: session.bridgeId,
      applicationId: call.applicationId,
      fromNumber: call.fromNumber,
      toNumber: call.toNumber,
      dto,
    });
    return {
      api_id: randomUUID(),
      message: "call recording started",
      recording_id: row.id,
      url: this.recordings.recordingUrl(row.id),
    };
  }

  /** Stop every live recording of the call; the file is finalized afterwards. */
  async stopRecording(accountId: string, uuid: string) {
    await this.find(accountId, uuid);
    await this.recordings.stopAllForCall(uuid);
  }

  async transfer(accountId: string, uuid: string, dto: TransferCallDto) {
    const call = await this.find(accountId, uuid);
    const session = this.sessions.get(uuid);
    if (!session || this.life.isTerminal(call.status))
      throw new ConflictException(`call is not live (status ${call.status})`);

    // transfer: swap the application leg, keep the GSM leg and bridge.
    if (!session.answered || !session.bridgeId)
      throw new ConflictException("call is not bridged yet");
    if (session.pendingTransfer)
      throw new ConflictException("a transfer is already in progress");
    const target = await this.apps.getEntity(accountId, dto.applicationId);
    if (!target.enabled)
      throw new BadRequestException("target application is disabled");
    const nextId = `app-${uuid}-${Date.now()}`;
    const pending: NonNullable<CallSession["pendingTransfer"]> = {
      channelId: nextId,
      media: this.mediaFactory.fromApplication(
        target,
        await this.accounts.callbackSecret(accountId),
      ),
      extraHeaders: null,
    };
    session.pendingTransfer = pending;
    try {
      await this.origination.originateAppLeg(
        session,
        nextId,
        `transfer-leg,${uuid}`,
        {
          media: pending.media,
          extraHeaders: null,
          onResolved: (r) => {
            if (r.record && !session.recordStarted) pending.record = r.record;
          },
        },
      );
      // The leg can answer before originateAppLeg() returns; only arm the
      // watchdog if this pending transfer is still the active one.
      if (session.pendingTransfer === pending) {
        pending.timer = setTimeout(() => {
          if (session.pendingTransfer !== pending) return;
          session.pendingTransfer = undefined;
          this.log.warn(`transfer leg ${nextId} for ${uuid} was not answered`);
          void this.ari.hangup(nextId, 16);
        }, WATCHDOG_MS);
      }
    } catch (e) {
      if (session.pendingTransfer === pending) {
        if (pending.timer) clearTimeout(pending.timer);
        session.pendingTransfer = undefined;
      }
      throw new BadGatewayException(
        `could not reach target application: ${(e as Error).message}`,
      );
    }
    return this.find(accountId, uuid);
  }
}
