import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { and, asc, count, eq, inArray } from "drizzle-orm";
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
  numbers,
  routes,
  type Application,
  type NewApplication,
  type NumberEntity,
  type RouteDirection,
} from "@gsm2sip-telephony/database";
import { AppConfig } from "../../config/configuration.js";
import {
  AddRouteDto,
  CreateApplicationDto,
  UpdateApplicationDto,
} from "./dto/applications.dto.js";
import { answerUrlProblem, setUrlPolicy } from "./answer-url.js";

/** API view: the application row is already secret-free. */
export type PublicApplication = Application;

export function toPublicApplication(app: Application): PublicApplication {
  return app;
}

/** PATCH semantics: only `undefined` falls back; `null` is an explicit value. */
const pick = <T>(
  next: T | undefined,
  current: T,
  map: (value: T) => T = (value) => value,
): T => (next !== undefined ? map(next) : current);

type CallbackField =
  | "fallbackAnswerUrl"
  | "fallbackMethod"
  | "hangupUrl"
  | "hangupMethod"
  | "messageUrl"
  | "messageMethod";

function callbackValues(
  dto: CreateApplicationDto,
): Pick<NewApplication, CallbackField> {
  return {
    fallbackAnswerUrl: dto.fallbackAnswerUrl ?? null,
    fallbackMethod: dto.fallbackMethod ?? "POST",
    // The hangup URL defaults to the answer URL.
    hangupUrl: dto.hangupUrl ?? dto.answerUrl,
    hangupMethod: dto.hangupMethod ?? "POST",
    messageUrl: dto.messageUrl ?? null,
    messageMethod: dto.messageMethod ?? "POST",
  };
}

function callbackPatch(
  dto: UpdateApplicationDto,
): Partial<Pick<NewApplication, CallbackField>> {
  const patch: Partial<Pick<NewApplication, CallbackField>> = {};
  if (dto.fallbackAnswerUrl !== undefined)
    patch.fallbackAnswerUrl = dto.fallbackAnswerUrl;
  if (dto.fallbackMethod !== undefined)
    patch.fallbackMethod = dto.fallbackMethod;
  if (dto.hangupUrl !== undefined) patch.hangupUrl = dto.hangupUrl;
  if (dto.hangupMethod !== undefined) patch.hangupMethod = dto.hangupMethod;
  if (dto.messageUrl !== undefined) patch.messageUrl = dto.messageUrl;
  if (dto.messageMethod !== undefined) patch.messageMethod = dto.messageMethod;
  return patch;
}

@Injectable()
export class ApplicationsService {
  private readonly allowInsecureWs: boolean;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    config: ConfigService<AppConfig, true>,
  ) {
    this.allowInsecureWs = config.getOrThrow("security.allowInsecureWs", {
      infer: true,
    });
    setUrlPolicy({ allowInsecure: this.allowInsecureWs });
  }

  async create(
    accountId: string,
    dto: CreateApplicationDto,
  ): Promise<PublicApplication> {
    const uriProblem = answerUrlProblem(dto.answerUrl, {
      allowInsecure: this.allowInsecureWs,
    });
    if (uriProblem) throw new BadRequestException(uriProblem);
    try {
      const [app] = await this.db
        .insert(applications)
        .values({
          accountId,
          name: dto.name,
          answerUrl: dto.answerUrl,
          answerMethod: dto.answerMethod ?? "POST",
          ...callbackValues(dto),
          enabled: dto.enabled ?? true,
        })
        .returning();
      return toPublicApplication(app);
    } catch (e) {
      rethrowUniqueViolation(e, "application name already exists");
    }
  }

  async list(accountId: string, limit?: number, offset?: number) {
    const take = clampLimit(limit);
    const skip = clampOffset(offset);
    const where = eq(applications.accountId, accountId);
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(applications)
        .where(where)
        // Stable order for offset pagination when created_at ties.
        .orderBy(asc(applications.createdAt), asc(applications.id))
        .limit(take)
        .offset(skip),
      this.db.select({ total: count() }).from(applications).where(where),
    ]);
    return pageEnvelope(
      "/v1/applications",
      {},
      take,
      skip,
      Number(totals[0]?.total ?? 0),
      rows.map(toPublicApplication),
    );
  }

  /** Internal full row for call resolution and tenant-scoped lookups. */
  async getEntity(accountId: string, id: string): Promise<Application> {
    const [app] = await this.db
      .select()
      .from(applications)
      .where(
        and(eq(applications.id, id), eq(applications.accountId, accountId)),
      )
      .limit(1);
    if (!app) throw new NotFoundException("application not found");
    return app;
  }

  async get(accountId: string, id: string): Promise<PublicApplication> {
    return toPublicApplication(await this.getEntity(accountId, id));
  }

  async update(
    accountId: string,
    id: string,
    dto: UpdateApplicationDto,
  ): Promise<PublicApplication> {
    const app = await this.getEntity(accountId, id);
    const patch: Partial<NewApplication> = {
      updatedAt: new Date(),
      ...callbackPatch(dto),
    };

    const answerUrl = pick(dto.answerUrl, app.answerUrl);
    const uriProblem = answerUrlProblem(answerUrl, {
      allowInsecure: this.allowInsecureWs,
    });
    if (uriProblem) throw new BadRequestException(uriProblem);

    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.answerUrl !== undefined) patch.answerUrl = dto.answerUrl;
    if (dto.answerMethod !== undefined) patch.answerMethod = dto.answerMethod;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    try {
      const [updated] = await this.db
        .update(applications)
        .set(patch)
        .where(
          and(eq(applications.id, id), eq(applications.accountId, accountId)),
        )
        .returning();
      return toPublicApplication(updated);
    } catch (e) {
      rethrowUniqueViolation(e, "application name already exists");
    }
  }

  async remove(accountId: string, id: string) {
    await this.getEntity(accountId, id);
    await this.db
      .delete(applications)
      .where(
        and(eq(applications.id, id), eq(applications.accountId, accountId)),
      );
  }

  async addRoute(accountId: string, id: string, dto: AddRouteDto) {
    await this.getEntity(accountId, id);
    const [number] = await this.db
      .select({ msisdn: numbers.msisdn })
      .from(numbers)
      .where(
        and(eq(numbers.msisdn, dto.msisdn), eq(numbers.accountId, accountId)),
      )
      .limit(1);
    if (!number) throw new NotFoundException("number not found");

    try {
      const [route] = await this.db
        .insert(routes)
        .values({
          applicationId: id,
          accountId,
          msisdn: dto.msisdn,
          direction: dto.direction,
        })
        .returning();
      return route;
    } catch (e) {
      rethrowUniqueViolation(e, "route already exists");
    }
  }

  async listRoutes(
    accountId: string,
    id: string,
    limit?: number,
    offset?: number,
  ) {
    await this.getEntity(accountId, id);
    const take = clampLimit(limit);
    const skip = clampOffset(offset);
    const where = and(
      eq(routes.applicationId, id),
      eq(routes.accountId, accountId),
    );
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(routes)
        .where(where)
        // Stable order for offset pagination (composite primary key).
        .orderBy(asc(routes.msisdn), asc(routes.direction))
        .limit(take)
        .offset(skip),
      this.db.select({ total: count() }).from(routes).where(where),
    ]);
    return pageEnvelope(
      `/v1/applications/${id}/routes`,
      {},
      take,
      skip,
      Number(totals[0]?.total ?? 0),
      rows,
    );
  }

  async removeRoute(
    accountId: string,
    id: string,
    msisdn: string,
    direction: string,
  ) {
    await this.getEntity(accountId, id);
    await this.db
      .delete(routes)
      .where(
        and(
          eq(routes.applicationId, id),
          eq(routes.accountId, accountId),
          eq(routes.msisdn, msisdn),
          eq(routes.direction, direction as RouteDirection),
        ),
      );
  }

  /** May `app` originate from `msisdn`? (bound as the number's application, or an outbound/both route) */
  async canUseForOutbound(
    accountId: string,
    appId: string,
    num: NumberEntity,
  ): Promise<boolean> {
    if (num.accountId !== accountId) return false;
    if (num.applicationId === appId) return true;
    const rows = await this.db
      .select({ msisdn: routes.msisdn })
      .from(routes)
      .where(
        and(
          eq(routes.applicationId, appId),
          eq(routes.accountId, accountId),
          eq(routes.msisdn, num.msisdn),
          inArray(routes.direction, ["outbound", "both"]),
        ),
      );
    return rows.length > 0;
  }
}
