import {
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { eq } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
import { clampLimit } from "../../common/utils/pagination.js";
import { rethrowUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  gateways,
  numbers,
  type Gateway,
  type NewGateway,
} from "@gsm2sip-telephony/database";
import { AriClient } from "../ari/ari.client.js";
import { PjsipProvisioningService } from "../provisioning/pjsip-provisioning.service.js";
import { CreateGatewayDto, UpdateGatewayDto } from "./dto/gateways.dto.js";

@Injectable()
export class GatewaysService implements OnApplicationBootstrap {
  private readonly log = new Logger(GatewaysService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly provisioning: PjsipProvisioningService,
    private readonly ari: AriClient,
  ) {}

  /** The DB is the source of truth: make sure Asterisk's ps_* rows match it. */
  async onApplicationBootstrap() {
    for (const g of await this.db
      .select()
      .from(gateways)
      .where(eq(gateways.enabled, true))) {
      try {
        await this.provisioning.upsert(g);
      } catch (e) {
        this.log.error(
          `provision ${g.sipUser} failed: ${(e as Error).message}`,
        );
      }
    }
  }

  @OnEvent("ari.connected")
  async resubscribe() {
    const rows = await this.db
      .select()
      .from(gateways)
      .where(eq(gateways.enabled, true));
    for (const g of rows) await this.provisioning.subscribe(g.sipUser);
  }

  /** Never expose the SIP password. */
  async view(g: Gateway) {
    const { sipPassword: _omit, ...rest } = g;
    const state = await this.ari.getEndpointState("PJSIP", g.sipUser);
    return { ...rest, endpointState: state };
  }

  async create(dto: CreateGatewayDto) {
    let g: Gateway;
    try {
      [g] = await this.db
        .insert(gateways)
        .values({
          name: dto.name,
          sipUser: dto.sip_user,
          sipPassword: dto.sip_password,
          host: dto.host ?? null,
        })
        .returning();
    } catch (e) {
      rethrowUniqueViolation(e, "gateway name or sip_user already exists");
    }
    await this.provisioning.upsert(g);
    return this.view(g);
  }

  async list(limit = 200) {
    const rows = await this.db
      .select()
      .from(gateways)
      .orderBy(gateways.createdAt)
      .limit(clampLimit(limit));
    return Promise.all(rows.map((g) => this.view(g)));
  }

  async getEntity(id: string) {
    const [g] = await this.db
      .select()
      .from(gateways)
      .where(eq(gateways.id, id))
      .limit(1);
    if (!g) throw new NotFoundException("gateway not found");
    return g;
  }

  async get(id: string) {
    return this.view(await this.getEntity(id));
  }

  async update(id: string, dto: UpdateGatewayDto) {
    await this.getEntity(id);
    const patch: Partial<NewGateway> = { updatedAt: new Date() };
    if (dto.sip_password !== undefined) patch.sipPassword = dto.sip_password;
    if (dto.host !== undefined) patch.host = dto.host;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    const [g] = await this.db
      .update(gateways)
      .set(patch)
      .where(eq(gateways.id, id))
      .returning();
    if (g.enabled) await this.provisioning.upsert(g);
    else await this.provisioning.remove(g.sipUser);
    return this.view(g);
  }

  async remove(id: string) {
    const g = await this.getEntity(id);
    await this.provisioning.remove(g.sipUser);
    await this.db.delete(gateways).where(eq(gateways.id, id));
  }

  /**
   * The app sends a MESSAGE with X-GW-Event: registered after every REGISTER,
   * listing its SIMs as X-GW-Number-N. Record the device and auto-create the SIMs.
   */
  async handleAnnouncement(sipUser: string, headers: Record<string, string>) {
    const [g] = await this.db
      .select()
      .from(gateways)
      .where(eq(gateways.sipUser, sipUser))
      .limit(1);
    if (!g) return;

    const deviceInfo = Object.fromEntries(
      Object.entries(headers).filter(
        ([k]) =>
          k.startsWith("x-gw-") &&
          !k.startsWith("x-gw-number") &&
          k !== "x-gw-event",
      ),
    );
    await this.db
      .update(gateways)
      .set({ deviceInfo, lastAnnouncedAt: new Date(), updatedAt: new Date() })
      .where(eq(gateways.id, g.id));

    for (const [k, v] of Object.entries(headers)) {
      if (!/^x-gw-number-\d+$/.test(k) || !isE164(v)) continue;
      const [created] = await this.db
        .insert(numbers)
        .values({ msisdn: v, gatewayId: g.id, applicationId: null })
        .onConflictDoNothing()
        .returning({ msisdn: numbers.msisdn });
      if (created) this.log.log(`discovered SIM ${v} on gateway ${g.sipUser}`);
    }
  }
}
