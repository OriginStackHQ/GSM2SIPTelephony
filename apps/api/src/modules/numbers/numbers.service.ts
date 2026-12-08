import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, count, eq } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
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
import {
  applications,
  gateways,
  numbers,
  type NewNumber,
} from "@gsm2sip-telephony/database";
import { CreateNumberDto, UpdateNumberDto } from "./dto/numbers.dto.js";

@Injectable()
export class NumbersService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  private async assertApp(accountId: string, id: string) {
    const [app] = await this.db
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(eq(applications.id, id), eq(applications.accountId, accountId)),
      )
      .limit(1);
    if (!app) throw new BadRequestException("applicationId does not exist");
  }

  async create(accountId: string, dto: CreateNumberDto) {
    const [gateway] = await this.db
      .select({ id: gateways.id })
      .from(gateways)
      .where(
        and(eq(gateways.id, dto.gatewayId), eq(gateways.accountId, accountId)),
      )
      .limit(1);
    if (!gateway) throw new BadRequestException("gatewayId does not exist");

    if (dto.applicationId) await this.assertApp(accountId, dto.applicationId);

    try {
      const [created] = await this.db
        .insert(numbers)
        .values({
          msisdn: dto.msisdn,
          accountId,
          gatewayId: dto.gatewayId,
          applicationId: dto.applicationId ?? null,
        })
        .returning();
      return created;
    } catch (e) {
      rethrowUniqueViolation(e, "number already exists");
    }
  }

  async list(
    accountId: string,
    gatewayId?: string,
    limit?: number,
    offset?: number,
  ) {
    const take = clampLimit(limit);
    const skip = clampOffset(offset);
    const where = and(
      eq(numbers.accountId, accountId),
      gatewayId ? eq(numbers.gatewayId, gatewayId) : undefined,
    );
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(numbers)
        .where(where)
        // Stable order for offset pagination when created_at ties.
        .orderBy(asc(numbers.createdAt), asc(numbers.msisdn))
        .limit(take)
        .offset(skip),
      this.db.select({ total: count() }).from(numbers).where(where),
    ]);
    return pageEnvelope(
      "/v1/numbers",
      { gatewayId },
      take,
      skip,
      Number(totals[0]?.total ?? 0),
      rows,
    );
  }

  async get(accountId: string, msisdn: string) {
    if (!isE164(msisdn)) throw new BadRequestException("msisdn must be +E.164");
    const [n] = await this.db
      .select()
      .from(numbers)
      .where(and(eq(numbers.msisdn, msisdn), eq(numbers.accountId, accountId)))
      .limit(1);
    if (!n) throw new NotFoundException("number not found");
    return n;
  }

  /** PLAN §5: a number has exactly one active application; this is just a row update. */
  async update(accountId: string, msisdn: string, dto: UpdateNumberDto) {
    await this.get(accountId, msisdn);
    const patch: Partial<NewNumber> = { updatedAt: new Date() };
    if (dto.applicationId !== undefined) {
      if (dto.applicationId) await this.assertApp(accountId, dto.applicationId);
      patch.applicationId = dto.applicationId;
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    const [n] = await this.db
      .update(numbers)
      .set(patch)
      .where(and(eq(numbers.msisdn, msisdn), eq(numbers.accountId, accountId)))
      .returning();
    return n;
  }

  async remove(accountId: string, msisdn: string) {
    await this.get(accountId, msisdn);
    await this.db
      .delete(numbers)
      .where(and(eq(numbers.msisdn, msisdn), eq(numbers.accountId, accountId)));
  }
}
