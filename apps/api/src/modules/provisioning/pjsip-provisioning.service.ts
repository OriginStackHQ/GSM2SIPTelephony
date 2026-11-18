import { Injectable, Logger } from "@nestjs/common";
import { sql } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import type { Gateway } from "@gsm2sip-telephony/database";
import { AriClient } from "../ari/ari.client.js";
import { AriEventsService } from "../ari/ari-events.service.js";

/**
 * Writes a gateway into Asterisk's PJSIP Realtime tables (PLAN §7).
 * One endpoint per DEVICE; numbers are selected by X-GSM-* headers, not by registration.
 *
 * The app sends its SIP username in the `From` user part of every request
 * (REGISTER, INVITE, SMS and delivery reports), so the endpoint uses
 * `identify_by=username`: no source-IP match to learn or sync, and phones
 * behind one NAT stay distinguishable.
 */
@Injectable()
export class PjsipProvisioningService {
  private readonly log = new Logger(PjsipProvisioningService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly ari: AriClient,
    private readonly events: AriEventsService,
  ) {}

  async upsert(g: Gateway): Promise<void> {
    const id = g.sipUser;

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
          (id, transport, aors, auth, context, message_context, identify_by,
           disallow, allow, direct_media, rtp_symmetric, force_rport,
           rewrite_contact, timers)
        VALUES (${id}, 'transport-udp', ${id}, ${`${id}-auth`}, 'from-gsm', 'sms-sink', 'username',
                'all', 'g722,ulaw,alaw', 'no', 'yes', 'yes', 'yes', 'no')
        ON CONFLICT (id) DO UPDATE SET
          transport=EXCLUDED.transport,
          aors=EXCLUDED.aors,
          auth=EXCLUDED.auth,
          context=EXCLUDED.context,
          message_context=EXCLUDED.message_context,
          identify_by=EXCLUDED.identify_by,
          disallow=EXCLUDED.disallow,
          allow=EXCLUDED.allow,
          direct_media=EXCLUDED.direct_media,
          rtp_symmetric=EXCLUDED.rtp_symmetric,
          force_rport=EXCLUDED.force_rport,
          rewrite_contact=EXCLUDED.rewrite_contact,
          timers=EXCLUDED.timers
      `);
      // Username identification only: remove any address-match row so this
      // endpoint is never identified by source IP.
      await tx.execute(
        sql`DELETE FROM ps_endpoint_id_ips WHERE endpoint=${id} OR id=${`${id}-identify`}`,
      );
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
    // PLAN: "insert rows + pjsip reload". Realtime rows are read on demand;
    // reload so Asterisk picks up the changed endpoint, including identify_by.
    await this.ari.reloadModule("res_pjsip.so");
    await this.subscribe(sipUser);
  }
}
