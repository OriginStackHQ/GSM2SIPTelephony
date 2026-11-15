import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { isE164 } from "../../common/utils/e164.js";
import { clampLimit } from "../../common/utils/pagination.js";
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

  private async assertApp(id: string) {
    const [app] = await this.db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.id, id))
      .limit(1);
    if (!app) throw new BadRequestException("applicationId does not exist");
  }

  async create(dto: CreateNumberDto) {
    const [gateway] = await this.db
      .select({ id: gateways.id })
      .from(gateways)
      .where(eq(gateways.id, dto.gatewayId))
      .limit(1);
    if (!gateway) throw new BadRequestException("gatewayId does not exist");

    if (dto.applicationId) await this.assertApp(dto.applicationId);

    try {
      const [created] = await this.db
        .insert(numbers)
        .values({
          msisdn: dto.msisdn,
          gatewayId: dto.gatewayId,
          applicationId: dto.applicationId ?? null,
        })
        .returning();
      return created;
    } catch (e) {
      rethrowUniqueViolation(e, "number already exists");
    }
  }

  list(gatewayId?: string, limit = 200) {
    return this.db
      .select()
      .from(numbers)
      .where(gatewayId ? eq(numbers.gatewayId, gatewayId) : undefined)
      .orderBy(asc(numbers.createdAt))
      .limit(clampLimit(limit));
  }

  async get(msisdn: string) {
    if (!isE164(msisdn)) throw new BadRequestException("msisdn must be +E.164");
    const [n] = await this.db
      .select()
      .from(numbers)
      .where(eq(numbers.msisdn, msisdn))
      .limit(1);
    if (!n) throw new NotFoundException("number not found");
    return n;
  }

  /** PLAN §5: a number has exactly one active application; this is just a row update. */
  async update(msisdn: string, dto: UpdateNumberDto) {
    await this.get(msisdn);
    const patch: Partial<NewNumber> = { updatedAt: new Date() };
    if (dto.applicationId !== undefined) {
      if (dto.applicationId) await this.assertApp(dto.applicationId);
      patch.applicationId = dto.applicationId;
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    const [n] = await this.db
      .update(numbers)
      .set(patch)
      .where(eq(numbers.msisdn, msisdn))
      .returning();
    return n;
  }

  async remove(msisdn: string) {
    await this.get(msisdn);
    await this.db.delete(numbers).where(eq(numbers.msisdn, msisdn));
  }
}
