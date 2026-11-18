import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "crypto";
import { desc, eq } from "drizzle-orm";
import { clampLimit } from "../../common/utils/pagination.js";
import { rethrowUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  calls,
  CALL_STATUSES,
  type CallStatus,
} from "@gsm2sip-telephony/database";
import { ApplicationsService } from "../applications/applications.service.js";
import { AriClient } from "../ari/ari.client.js";
import { findNumberWithGateway } from "../numbers/number-lookup.js";
import { WebhooksService } from "../webhooks/webhooks.service.js";
import { CallLifecycleService, WATCHDOG_MS } from "./call-lifecycle.service.js";
import { CallSession, CallSessions } from "./call-sessions.js";
import { buildGsmDial } from "./dial-string.js";
import { CallActionDto, CreateCallDto } from "./dto/calls.dto.js";

const RING_TIMEOUT_S = 45;
const RING_WATCHDOG_MS = (RING_TIMEOUT_S + 5) * 1000;

@Injectable()
export class CallsService {
  private readonly log = new Logger(CallsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly apps: ApplicationsService,
    private readonly ari: AriClient,
    private readonly sessions: CallSessions,
    private readonly life: CallLifecycleService,
    private readonly webhooks: WebhooksService,
  ) {}

  /**
   * PLAN §6.3. Dial the GSM leg through the chosen number; the call enters the Stasis app
   * once the remote party answers, and CallEventsService then attaches the application.
   */
  async create(dto: CreateCallDto) {
    const app = await this.apps.get(dto.applicationId);
    if (!app.enabled) throw new BadRequestException("application is disabled");

    const row = await findNumberWithGateway(this.db, dto.fromNumber);
    if (!row)
      throw new BadRequestException(`${dto.fromNumber} is not a known number`);
    const { number: num, gateway } = row;
    if (!num.enabled || !gateway.enabled)
      throw new ConflictException("number or its gateway is disabled");
    if (!(await this.apps.canUseForOutbound(app.id, num)))
      throw new ForbiddenException(
        "application is not authorised to place calls from this number",
      );

    const callUuid = randomUUID();
    try {
      await this.db.insert(calls).values({
        uuid: callUuid,
        direction: "outbound",
        fromNumber: dto.fromNumber,
        toNumber: dto.toNumber,
        number: dto.fromNumber,
        gatewayId: num.gatewayId,
        applicationId: app.id,
        status: "queued",
      });
    } catch (e) {
      // calls_one_live_per_number: the number already has a non-terminal call.
      rethrowUniqueViolation(e, "number is already handling a call");
    }

    const session: CallSession = {
      callUuid,
      direction: "outbound",
      gsmChannelId: `gsm-${callUuid}`,
      appChannelId: `app-${callUuid}`,
      application: app,
      gateway,
      fromNumber: dto.fromNumber,
      toNumber: dto.toNumber,
      answered: false,
      ended: false,
      extraHeaders: dto.extraHeaders ?? app.extraHeaders ?? null,
    };
    this.sessions.add(session);
    this.webhooks.emit(
      app.webhookUrl,
      "call.initiated",
      await this.get(callUuid),
    );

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
    // This gateway does not send a 180 for the originated leg, so alerting is
    // emitted as soon as Asterisk accepts the originate.
    await this.life.markRinging(session);
    // Covers ARI builds that don't report a never-answered originated channel.
    this.life.armWatchdog(session, RING_WATCHDOG_MS);
    return this.get(callUuid);
  }

  async get(uuid: string) {
    const [call] = await this.db
      .select()
      .from(calls)
      .where(eq(calls.uuid, uuid))
      .limit(1);
    if (!call) throw new NotFoundException("call not found");
    return call;
  }

  list(limit = 50, status?: string) {
    if (status && !CALL_STATUSES.includes(status as CallStatus))
      throw new BadRequestException(
        `status must be one of: ${CALL_STATUSES.join(", ")}`,
      );
    const take = clampLimit(limit);
    return this.db
      .select()
      .from(calls)
      .where(status ? eq(calls.status, status as CallStatus) : undefined)
      .orderBy(desc(calls.startedAt))
      .limit(take);
  }

  async act(uuid: string, dto: CallActionDto) {
    const call = await this.get(uuid);
    const session = this.sessions.get(uuid);
    if (!session || this.life.isTerminal(call.status))
      throw new ConflictException(`call is not live (status ${call.status})`);

    if (dto.action === "hangup") {
      await this.life.finalize(session, { cause: 16, source: "api" });
      return this.get(uuid);
    }

    // transfer: swap the application leg, keep the GSM leg and bridge.
    if (!session.answered || !session.bridgeId)
      throw new ConflictException("call is not bridged yet");
    const applicationId = dto.applicationId;
    if (!applicationId)
      throw new BadRequestException("applicationId is required for transfer");
    const target = await this.apps.get(applicationId);
    if (!target.enabled)
      throw new BadRequestException("target application is disabled");
    const nextId = `app-${uuid}-${Date.now()}`;
    session.pendingTransfer = {
      channelId: nextId,
      application: target,
      extraHeaders: target.extraHeaders ?? null,
    };
    try {
      await this.life.originateAppLeg(
        session,
        nextId,
        `transfer-leg,${uuid}`,
        target,
        target.extraHeaders ?? null,
      );
      // A transfer leg that never answers must not leak: drop the pending leg
      // and keep the current application running.
      session.pendingTransfer.timer = setTimeout(() => {
        if (session.pendingTransfer?.channelId !== nextId) return;
        session.pendingTransfer = undefined;
        this.log.warn(`transfer leg ${nextId} for ${uuid} was not answered`);
        void this.ari.hangup(nextId, 16);
      }, WATCHDOG_MS);
    } catch (e) {
      if (session.pendingTransfer?.timer)
        clearTimeout(session.pendingTransfer.timer);
      session.pendingTransfer = undefined;
      throw new BadGatewayException(
        `could not reach target application: ${(e as Error).message}`,
      );
    }
    return this.get(uuid);
  }
}
