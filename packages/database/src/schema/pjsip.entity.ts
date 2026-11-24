import {
  bigint,
  integer,
  pgTable,
  real,
  text,
  varchar,
} from "drizzle-orm/pg-core";

/**
 * Asterisk PJSIP Realtime tables (`res_config_pgsql`). Asterisk reads these at
 * runtime and owns `ps_contacts` (it rewrites registrations), so the columns
 * must match the Asterisk version pinned by `ASTERISK_TAG`. Enum-like values
 * are varchar on purpose: Asterisk only reads and writes the literal strings.
 */
export const psAors = pgTable("ps_aors", {
  id: varchar("id", { length: 255 }).primaryKey(),
  contact: varchar("contact", { length: 255 }),
  defaultExpiration: integer("default_expiration"),
  maximumExpiration: integer("maximum_expiration"),
  minimumExpiration: integer("minimum_expiration"),
  maxContacts: integer("max_contacts"),
  removeExisting: varchar("remove_existing", { length: 3 }),
  qualifyFrequency: integer("qualify_frequency"),
  qualifyTimeout: real("qualify_timeout"),
  qualify2xxOnly: varchar("qualify_2xx_only", { length: 5 }),
  authenticateQualify: varchar("authenticate_qualify", { length: 3 }),
  outboundProxy: varchar("outbound_proxy", { length: 255 }),
  supportPath: varchar("support_path", { length: 3 }),
  mailboxes: varchar("mailboxes", { length: 80 }),
  voicemailExtension: varchar("voicemail_extension", { length: 40 }),
});

export const psAuths = pgTable("ps_auths", {
  id: varchar("id", { length: 255 }).primaryKey(),
  authType: varchar("auth_type", { length: 16 }),
  nonceLifetime: integer("nonce_lifetime"),
  password: varchar("password", { length: 80 }),
  /** Preferred credential: `MD5:<hex>` or a bare MD5 HA1 hex digest. */
  passwordDigest: varchar("password_digest", { length: 1024 }),
  supportedAlgorithmsUas: varchar("supported_algorithms_uas", {
    length: 1024,
  }),
  supportedAlgorithmsUac: varchar("supported_algorithms_uac", {
    length: 1024,
  }),
  realm: varchar("realm", { length: 255 }),
  username: varchar("username", { length: 255 }),
});

export const psEndpoints = pgTable("ps_endpoints", {
  id: varchar("id", { length: 255 }).primaryKey(),
  transport: varchar("transport", { length: 40 }),
  aors: varchar("aors", { length: 2048 }),
  auth: varchar("auth", { length: 255 }),
  context: varchar("context", { length: 40 }),
  messageContext: varchar("message_context", { length: 40 }),
  disallow: varchar("disallow", { length: 200 }),
  allow: varchar("allow", { length: 200 }),
  directMedia: varchar("direct_media", { length: 3 }),
  rtpSymmetric: varchar("rtp_symmetric", { length: 3 }),
  forceRport: varchar("force_rport", { length: 3 }),
  rewriteContact: varchar("rewrite_contact", { length: 3 }),
  timers: varchar("timers", { length: 3 }),
  identifyBy: varchar("identify_by", { length: 80 }),
  callerid: varchar("callerid", { length: 40 }),
  mailboxes: varchar("mailboxes", { length: 80 }),
});

export const psEndpointIdIps = pgTable("ps_endpoint_id_ips", {
  id: varchar("id", { length: 255 }).primaryKey(),
  endpoint: varchar("endpoint", { length: 255 }),
  match: varchar("match", { length: 80 }),
  srvLookups: varchar("srv_lookups", { length: 3 }),
  matchHeader: varchar("match_header", { length: 255 }),
});

/** Written by `res_pjsip` on registration; the control plane only reads/clears it. */
export const psContacts = pgTable("ps_contacts", {
  id: varchar("id", { length: 255 }).primaryKey(),
  uri: varchar("uri", { length: 511 }),
  expirationTime: bigint("expiration_time", { mode: "number" }),
  qualifyFrequency: integer("qualify_frequency"),
  outboundProxy: varchar("outbound_proxy", { length: 255 }),
  path: text("path"),
  userAgent: varchar("user_agent", { length: 255 }),
  qualifyTimeout: real("qualify_timeout"),
  qualify2xxOnly: varchar("qualify_2xx_only", { length: 5 }),
  regServer: varchar("reg_server", { length: 255 }),
  authenticateQualify: varchar("authenticate_qualify", { length: 3 }),
  viaAddr: varchar("via_addr", { length: 40 }),
  viaPort: integer("via_port"),
  callId: varchar("call_id", { length: 255 }),
  endpoint: varchar("endpoint", { length: 255 }),
  pruneOnBoot: varchar("prune_on_boot", { length: 3 }),
});

export type PsAor = typeof psAors.$inferSelect;
export type PsAuth = typeof psAuths.$inferSelect;
export type PsEndpoint = typeof psEndpoints.$inferSelect;
export type PsEndpointIdIp = typeof psEndpointIdIps.$inferSelect;
export type PsContact = typeof psContacts.$inferSelect;
