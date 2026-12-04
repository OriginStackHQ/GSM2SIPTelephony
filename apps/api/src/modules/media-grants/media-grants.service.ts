import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { eq, lt } from "drizzle-orm";
import { Cron, CronExpression } from "@nestjs/schedule";
import {
  calls,
  mediaGrants,
  type MediaGrant,
} from "@gsm2sip-telephony/database";
import { AppConfig } from "../../config/configuration.js";
import {
  decryptSecret,
  deriveKey,
  encryptSecret,
} from "../../common/utils/secret-box.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";

/** Long enough for a call to reconnect; finalize deletes it earlier. */
const GRANT_TTL_MS = 12 * 60 * 60 * 1000;

export interface CreateGrantInput {
  accountId: string;
  callUuid: string;
  applicationId: string | null;
  codec: "ulaw";
  uri: string;
  extraHeaders?: string | null;
  contentType: string;
  bidirectional: boolean;
  keepCallAlive: boolean;
  statusCallbackUrl?: string | null;
  statusCallbackMethod?: "POST" | "GET" | null;
  statusCallbackSecret?: string | null;
}

export interface RedeemedGrant extends Omit<
  MediaGrant,
  "statusCallbackSecret" | "expiresAt" | "createdAt"
> {
  statusCallbackSecret: string | null;
}

@Injectable()
export class MediaGrantsService {
  private readonly log = new Logger(MediaGrantsService.name);
  private readonly key: Buffer;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    config: ConfigService<AppConfig, true>,
  ) {
    this.key = deriveKey(
      config.getOrThrow("security.credentialKey", { infer: true }),
    );
  }

  async create(input: CreateGrantInput): Promise<MediaGrant> {
    const [grant] = await this.db
      .insert(mediaGrants)
      .values({
        accountId: input.accountId,
        callUuid: input.callUuid,
        applicationId: input.applicationId,
        route: "edge",
        uri: input.uri,
        extraHeaders: input.extraHeaders ?? null,
        contentType: input.contentType,
        codec: input.codec,
        bidirectional: input.bidirectional,
        keepCallAlive: input.keepCallAlive,
        statusCallbackUrl: input.statusCallbackUrl ?? null,
        statusCallbackMethod: input.statusCallbackMethod ?? null,
        statusCallbackSecret: input.statusCallbackSecret
          ? encryptSecret(input.statusCallbackSecret, this.key)
          : null,
        expiresAt: new Date(Date.now() + GRANT_TTL_MS),
      })
      .returning();
    return grant;
  }

  /** Edge-only: redeem a live call's grant and decrypt its credentials once. */
  async redeem(id: string, callId: string): Promise<RedeemedGrant> {
    const [grant] = await this.db
      .select()
      .from(mediaGrants)
      .where(eq(mediaGrants.id, id))
      .limit(1);
    if (!grant || grant.expiresAt.getTime() <= Date.now())
      throw new NotFoundException("unknown or expired media grant");
    if (grant.callUuid !== callId)
      throw new ConflictException("grant does not belong to this call");

    const [call] = await this.db
      .select({ status: calls.status })
      .from(calls)
      .where(eq(calls.uuid, callId))
      .limit(1);
    if (!call || !["queued", "ringing", "in-progress"].includes(call.status))
      throw new ConflictException("call is not live");

    const { statusCallbackSecret, ...rest } = grant;
    return {
      ...rest,
      statusCallbackSecret: statusCallbackSecret
        ? decryptSecret(statusCallbackSecret, this.key)
        : null,
    };
  }

  async deleteForCall(callUuid: string): Promise<void> {
    try {
      await this.db
        .delete(mediaGrants)
        .where(eq(mediaGrants.callUuid, callUuid));
    } catch (e) {
      this.log.warn(
        `delete grant for ${callUuid} failed: ${(e as Error).message}`,
      );
    }
  }

  @Cron(CronExpression.EVERY_HOUR, { waitForCompletion: true })
  async purgeExpired(): Promise<void> {
    const removed = await this.db
      .delete(mediaGrants)
      .where(lt(mediaGrants.expiresAt, new Date()))
      .returning({ id: mediaGrants.id });
    if (removed.length)
      this.log.log(`purged ${removed.length} expired media grant(s)`);
  }
}
