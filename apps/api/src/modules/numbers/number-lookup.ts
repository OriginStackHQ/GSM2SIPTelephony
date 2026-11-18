import { eq } from "drizzle-orm";
import { gateways, numbers } from "@gsm2sip-telephony/database";
import type { Database } from "../../database/database.module.js";

/** A number joined with the gateway that owns it; undefined when unknown. */
export async function findNumberWithGateway(db: Database, msisdn: string) {
  const [row] = await db
    .select({ number: numbers, gateway: gateways })
    .from(numbers)
    .innerJoin(gateways, eq(numbers.gatewayId, gateways.id))
    .where(eq(numbers.msisdn, msisdn))
    .limit(1);
  return row;
}
