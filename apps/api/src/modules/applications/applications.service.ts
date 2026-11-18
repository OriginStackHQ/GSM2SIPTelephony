import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, asc, eq, inArray } from "drizzle-orm";
import { clampLimit } from "../../common/utils/pagination.js";
import { rethrowUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import {
  applications,
  numbers,
  routes,
  type NewApplication,
  type NumberEntity,
  type RouteDirection,
} from "@gsm2sip-telephony/database";
import {
  AddRouteDto,
  CreateApplicationDto,
  UpdateApplicationDto,
} from "./dto/applications.dto.js";
import { isValidTargetUri } from "./target-uri.js";

@Injectable()
export class ApplicationsService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async create(dto: CreateApplicationDto) {
    try {
      const [app] = await this.db
        .insert(applications)
        .values({
          name: dto.name,
          targetType: dto.targetType,
          targetUri: dto.targetUri,
          webhookUrl: dto.webhookUrl ?? null,
          extraHeaders: dto.extraHeaders ?? null,
        })
        .returning();
      return app;
    } catch (e) {
      rethrowUniqueViolation(e, "application name already exists");
    }
  }

  list(limit = 200) {
    return this.db
      .select()
      .from(applications)
      .orderBy(asc(applications.createdAt))
      .limit(clampLimit(limit));
  }

  async get(id: string) {
    const [app] = await this.db
      .select()
      .from(applications)
      .where(eq(applications.id, id))
      .limit(1);
    if (!app) throw new NotFoundException("application not found");
    return app;
  }

  async update(id: string, dto: UpdateApplicationDto) {
    const app = await this.get(id);
    const patch: Partial<NewApplication> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.targetUri !== undefined) {
      if (!isValidTargetUri(app.targetType, dto.targetUri))
        throw new BadRequestException(
          `invalid targetUri for ${app.targetType}`,
        );
      patch.targetUri = dto.targetUri;
    }
    if (dto.webhookUrl !== undefined) patch.webhookUrl = dto.webhookUrl;
    if (dto.extraHeaders !== undefined) patch.extraHeaders = dto.extraHeaders;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    try {
      const [updated] = await this.db
        .update(applications)
        .set(patch)
        .where(eq(applications.id, id))
        .returning();
      return updated;
    } catch (e) {
      rethrowUniqueViolation(e, "application name already exists");
    }
  }

  async remove(id: string) {
    await this.get(id);
    await this.db.delete(applications).where(eq(applications.id, id));
  }

  async addRoute(id: string, dto: AddRouteDto) {
    await this.get(id);
    const [number] = await this.db
      .select({ msisdn: numbers.msisdn })
      .from(numbers)
      .where(eq(numbers.msisdn, dto.msisdn))
      .limit(1);
    if (!number) throw new NotFoundException("number not found");

    try {
      const [route] = await this.db
        .insert(routes)
        .values({
          applicationId: id,
          msisdn: dto.msisdn,
          direction: dto.direction,
        })
        .returning();
      return route;
    } catch (e) {
      rethrowUniqueViolation(e, "route already exists");
    }
  }

  listRoutes(id: string) {
    return this.db.select().from(routes).where(eq(routes.applicationId, id));
  }

  async removeRoute(id: string, msisdn: string, direction: string) {
    await this.db
      .delete(routes)
      .where(
        and(
          eq(routes.applicationId, id),
          eq(routes.msisdn, msisdn),
          eq(routes.direction, direction as RouteDirection),
        ),
      );
  }

  /** May `app` originate from `msisdn`? (bound as the number's application, or an outbound/both route) */
  async canUseForOutbound(appId: string, num: NumberEntity): Promise<boolean> {
    if (num.applicationId === appId) return true;
    const rows = await this.db
      .select({ msisdn: routes.msisdn })
      .from(routes)
      .where(
        and(
          eq(routes.applicationId, appId),
          eq(routes.msisdn, num.msisdn),
          inArray(routes.direction, ["outbound", "both"]),
        ),
      );
    return rows.length > 0;
  }
}
