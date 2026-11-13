import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { sql } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import type { Gateway } from "@gsm2sip-telephony/database";
import { AriClient } from "../ari/ari.client.js";
import { AriEventsService } from "../ari/ari-events.service.js";
import { AppConfig } from "../../config/configuration.js";

/**
 * Writes a gateway into Asterisk's PJSIP Realtime tables (PLAN §7).
 * One endpoint per DEVICE; SIMs are selected by X-GSM-* headers, not by registration.
 */
@Injectable()
export class PjsipProvisioningService {
  private readonly log = new Logger(PjsipProvisioningService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly events: AriEventsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async upsert(g: Gateway): Promise<void> {
    const id = g.sipUser;
    const match =
      g.host ||
      this.config.getOrThrow("gateway.defaultMatch", { infer: true }) ||
      "";

    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO ps_auths (id, auth_type, username, password)
        VALUES (${`${id}-auth`}, 'userpass', ${g.sipUser}, ${g.sipPassword})
        ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, password=EXCLUDED.password
      `);
      await tx.execute(sql`
        INSERT INTO ps_aors (id, max_contacts, maximum_expiration, remove_existing, qualify_frequency)
        VALUES (${id}, 1, 120, 'yes', 30)
        ON CONFLICT (id) DO UPDATE SET
          max_contacts=EXCLUDED.max_contacts,
          maximum_expiration=EXCLUDED.maximum_expiration,
          remove_existing=EXCLUDED.remove_existing,
          qualify_frequency=EXCLUDED.qualify_frequency
      `);
      await tx.execute(sql`
        INSERT INTO ps_endpoints
          (id, transport, aors, auth, context, message_context, disallow, allow,
           direct_media, rtp_symmetric, force_rport, rewrite_contact, timers)
        VALUES (${id}, 'transport-udp', ${id}, ${`${id}-auth`}, 'from-gsm', 'sms-sink', 'all', 'g722,ulaw,alaw',
                'no', 'yes', 'yes', 'yes', 'no')
        ON CONFLICT (id) DO UPDATE SET
          transport=EXCLUDED.transport,
          aors=EXCLUDED.aors,
          auth=EXCLUDED.auth,
          context=EXCLUDED.context,
          message_context=EXCLUDED.message_context,
          disallow=EXCLUDED.disallow,
          allow=EXCLUDED.allow,
          direct_media=EXCLUDED.direct_media,
          rtp_symmetric=EXCLUDED.rtp_symmetric,
          force_rport=EXCLUDED.force_rport,
          rewrite_contact=EXCLUDED.rewrite_contact,
          timers=EXCLUDED.timers
      `);
      if (match) {
        await tx.execute(sql`
          INSERT INTO ps_endpoint_id_ips (id, endpoint, "match")
          VALUES (${`${id}-identify`}, ${id}, ${match})
          ON CONFLICT (id) DO UPDATE SET "match"=EXCLUDED."match"
        `);
      } else {
        await tx.execute(
          sql`DELETE FROM ps_endpoint_id_ips WHERE id=${`${id}-identify`}`,
        );
        this.log.warn(
          `Gateway ${id} has no host/DEFAULT_GATEWAY_MATCH: it can REGISTER but MESSAGE/INVITE ` +
            `(From: +E.164) will not be identified.`,
        );
      }
    });

    await this.afterChange(id);
  }

  async remove(sipUser: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`DELETE FROM ps_endpoint_id_ips WHERE endpoint=${sipUser}`,
      );
      await tx.execute(sql`DELETE FROM ps_endpoints WHERE id=${sipUser}`);
      await tx.execute(sql`DELETE FROM ps_aors WHERE id=${sipUser}`);
      await tx.execute(sql`DELETE FROM ps_auths WHERE id=${`${sipUser}-auth`}`);
      await tx.execute(sql`DELETE FROM ps_contacts WHERE endpoint=${sipUser}`);
    });
    await this.ari.reloadModule("res_pjsip.so");
  }

  /** (Re)subscribe the Stasis app to an endpoint so TextMessageReceived arrives. */
  async subscribe(sipUser: string): Promise<void> {
    if (!this.events.connected) return; // ari.connected handler resubscribes everything
    try {
      await this.ari.subscribe(`endpoint:PJSIP/${sipUser}`);
    } catch (e) {
      this.log.warn(
        `subscribe endpoint ${sipUser} failed: ${(e as Error).message}`,
      );
    }
  }

  private async afterChange(sipUser: string) {
    // PLAN: "insert rows + pjsip reload". Realtime objects are looked up on demand;
    // the reload flushes cached identify rows. Best effort.
    await this.ari.reloadModule("res_pjsip.so");
    await this.subscribe(sipUser);
  }
}
