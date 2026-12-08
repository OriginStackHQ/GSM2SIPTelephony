import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { and, asc, count, eq } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
import {
  clampLimit,
  clampOffset,
  pageEnvelope,
} from "../../common/utils/pagination.js";
import { sipHa1 } from "../../common/utils/sip-digest.js";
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
    // Re-provision too: a create/update whose ARI reload failed must not stay
    // stale until the next restart.
    for (const g of rows) {
      try {
        await this.provisioning.upsert(g, { reload: false, subscribe: false });
      } catch (e) {
        this.log.error(
          `provision ${g.sipUser} failed: ${(e as Error).message}`,
        );
      }
    }
    if (rows.length) await this.ari.reloadModule("res_pjsip.so");
    for (const g of rows) await this.provisioning.subscribe(g.sipUser);
  }

  /** Never expose the SIP password. */
  async view(g: Gateway) {
    const { sipPasswordDigest: _omit, ...rest } = g;
    const state = await this.ari.getEndpointState("PJSIP", g.sipUser);
    return { ...rest, endpointState: state };
  }

  async create(accountId: string, dto: CreateGatewayDto) {
    let g: Gateway;
    try {
      [g] = await this.db
        .insert(gateways)
        .values({
          accountId,
          name: dto.name,
          sipUser: dto.sipUser,
          sipPasswordDigest: sipHa1(dto.sipUser, dto.sipPassword),
        })
        .returning();
    } catch (e) {
      rethrowUniqueViolation(e, "gateway name or sipUser already exists");
    }
    try {
      await this.provisioning.upsert(g);
    } catch (e) {
      this.log.error(`provision ${g.sipUser} failed: ${(e as Error).message}`);
      throw new BadGatewayException(
        `gateway saved but Asterisk provisioning failed: ${(e as Error).message}`,
      );
    }
    return this.view(g);
  }

  async list(accountId: string, limit?: number, offset?: number) {
    const take = clampLimit(limit);
    const skip = clampOffset(offset);
    const where = eq(gateways.accountId, accountId);
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(gateways)
        .where(where)
        // Stable order for offset pagination when created_at ties.
        .orderBy(asc(gateways.createdAt), asc(gateways.id))
        .limit(take)
        .offset(skip),
      this.db.select({ total: count() }).from(gateways).where(where),
    ]);
    const objects = await Promise.all(rows.map((g) => this.view(g)));
    return pageEnvelope(
      "/v1/gateways",
      {},
      take,
      skip,
      Number(totals[0]?.total ?? 0),
      objects,
    );
  }

  async getEntity(accountId: string, id: string) {
    const [g] = await this.db
      .select()
      .from(gateways)
      .where(and(eq(gateways.id, id), eq(gateways.accountId, accountId)))
      .limit(1);
    if (!g) throw new NotFoundException("gateway not found");
    return g;
  }

  async get(accountId: string, id: string) {
    return this.view(await this.getEntity(accountId, id));
  }

  async update(accountId: string, id: string, dto: UpdateGatewayDto) {
    const g = await this.getEntity(accountId, id);
    const patch: Partial<NewGateway> = { updatedAt: new Date() };
    if (dto.sipPassword !== undefined)
      patch.sipPasswordDigest = sipHa1(g.sipUser, dto.sipPassword);
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    const [updated] = await this.db
      .update(gateways)
      .set(patch)
      .where(and(eq(gateways.id, id), eq(gateways.accountId, accountId)))
      .returning();
    try {
      if (updated.enabled) await this.provisioning.upsert(updated);
      else await this.provisioning.remove(updated.sipUser);
    } catch (e) {
      this.log.error(
        `provision ${updated.sipUser} failed: ${(e as Error).message}`,
      );
      throw new BadGatewayException(
        `gateway updated but Asterisk provisioning failed: ${(e as Error).message}`,
      );
    }
    return this.view(updated);
  }

  async remove(accountId: string, id: string) {
    const g = await this.getEntity(accountId, id);
    try {
      await this.provisioning.remove(g.sipUser);
    } catch (e) {
      this.log.error(`remove ${g.sipUser} failed: ${(e as Error).message}`);
      throw new BadGatewayException(
        `could not remove Asterisk provisioning: ${(e as Error).message}`,
      );
    }
    await this.db
      .delete(gateways)
      .where(and(eq(gateways.id, id), eq(gateways.accountId, accountId)));
  }

  /**
   * The app sends a MESSAGE with X-GW-Event: registered after every REGISTER,
   * listing its numbers as X-GW-Number-N. Record the device and auto-create the numbers.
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
        .values({
          msisdn: v,
          accountId: g.accountId,
          gatewayId: g.id,
          applicationId: null,
        })
        .onConflictDoNothing()
        .returning({ msisdn: numbers.msisdn });
      if (created) {
        this.log.log(`discovered number ${v} on gateway ${g.sipUser}`);
        continue;
      }
      // The MSISDN is globally unique. A conflict with another account means
      // two physical SIMs reported the same number: keep the original owner,
      // but make the operational signal visible.
      const [existing] = await this.db
        .select({ accountId: numbers.accountId })
        .from(numbers)
        .where(eq(numbers.msisdn, v))
        .limit(1);
      if (existing && existing.accountId !== g.accountId)
        this.log.warn(
          `number ${v} reported by gateway ${g.sipUser} belongs to another account`,
        );
    }
  }
}
