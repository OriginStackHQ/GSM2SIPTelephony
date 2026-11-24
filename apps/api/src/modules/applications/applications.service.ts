import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { and, asc, eq, inArray } from "drizzle-orm";
import { clampLimit } from "../../common/utils/pagination.js";
import { rethrowUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  deriveKey,
  encryptSecret,
} from "../../common/utils/secret-box.js";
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
import { normalizeExtraHeaders } from "../calls/extra-headers.js";
import {
  AddRouteDto,
  CreateApplicationDto,
  setUrlPolicy,
  UpdateApplicationDto,
} from "./dto/applications.dto.js";
import { canonicalContentType, contentTypeProblem } from "./content-type.js";
import { answerUrlProblem } from "./answer-url.js";

/** API view: never leaks the encrypted secret; the flag says whether one is set. */
export type PublicApplication = Omit<Application, "callbackSecret"> & {
  hasCallbackSecret: boolean;
  /** Returned only by `create`, once, so the operator can sign requests. */
  callbackSecret?: string;
};

export function toPublicApplication(
  app: Application,
  revealedSecret?: string,
): PublicApplication {
  const { callbackSecret, ...rest } = app;
  return {
    ...rest,
    hasCallbackSecret: Boolean(callbackSecret),
    ...(revealedSecret ? { callbackSecret: revealedSecret } : {}),
  };
}

/** PATCH semantics: only `undefined` falls back; `null` is an explicit value. */
const pick = <T>(
  next: T | undefined,
  current: T,
  map: (value: T) => T = (value) => value,
): T => (next !== undefined ? map(next) : current);

type CallbackField =
  | "statusCallbackUrl"
  | "statusCallbackMethod"
  | "ringUrl"
  | "ringMethod"
  | "hangupUrl"
  | "hangupMethod"
  | "messageUrl"
  | "messageMethod"
  | "webhookUrl";

function callbackValues(
  dto: CreateApplicationDto,
): Pick<NewApplication, CallbackField> {
  return {
    statusCallbackUrl: dto.statusCallbackUrl ?? null,
    statusCallbackMethod: dto.statusCallbackMethod ?? "POST",
    ringUrl: dto.ringUrl ?? null,
    ringMethod: dto.ringMethod ?? "POST",
    hangupUrl: dto.hangupUrl ?? null,
    hangupMethod: dto.hangupMethod ?? "POST",
    messageUrl: dto.messageUrl ?? null,
    messageMethod: dto.messageMethod ?? "POST",
    webhookUrl: dto.webhookUrl ?? null,
  };
}

function callbackPatch(
  dto: UpdateApplicationDto,
): Partial<Pick<NewApplication, CallbackField>> {
  const patch: Partial<Pick<NewApplication, CallbackField>> = {};
  if (dto.statusCallbackUrl !== undefined)
    patch.statusCallbackUrl = dto.statusCallbackUrl;
  if (dto.statusCallbackMethod !== undefined)
    patch.statusCallbackMethod = dto.statusCallbackMethod;
  if (dto.ringUrl !== undefined) patch.ringUrl = dto.ringUrl;
  if (dto.ringMethod !== undefined) patch.ringMethod = dto.ringMethod;
  if (dto.hangupUrl !== undefined) patch.hangupUrl = dto.hangupUrl;
  if (dto.hangupMethod !== undefined) patch.hangupMethod = dto.hangupMethod;
  if (dto.messageUrl !== undefined) patch.messageUrl = dto.messageUrl;
  if (dto.messageMethod !== undefined) patch.messageMethod = dto.messageMethod;
  if (dto.webhookUrl !== undefined) patch.webhookUrl = dto.webhookUrl;
  return patch;
}

@Injectable()
export class ApplicationsService {
  private readonly key: Buffer;
  private readonly allowInsecureWs: boolean;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    config: ConfigService<AppConfig, true>,
  ) {
    this.key = deriveKey(
      config.getOrThrow("security.credentialKey", { infer: true }),
    );
    this.allowInsecureWs = config.getOrThrow("security.allowInsecureWs", {
      infer: true,
    });
    setUrlPolicy({ allowInsecure: this.allowInsecureWs });
  }

  async create(dto: CreateApplicationDto): Promise<PublicApplication> {
    const isWebsocket = dto.targetType === "websocket";
    const uriProblem = answerUrlProblem(dto.targetType, dto.answerUrl, {
      allowInsecure: this.allowInsecureWs,
    });
    if (uriProblem) throw new BadRequestException(uriProblem);
    if (!isWebsocket && dto.contentType !== undefined)
      throw new BadRequestException(
        "contentType is only for websocket applications",
      );
    const secret = dto.callbackSecret;
    try {
      const [app] = await this.db
        .insert(applications)
        .values({
          name: dto.name,
          targetType: dto.targetType,
          answerUrl: dto.answerUrl,
          answerMethod: dto.answerMethod ?? "POST",
          callbackSecret: encryptSecret(secret, this.key),
          contentType: isWebsocket
            ? canonicalContentType(dto.contentType)
            : null,
          bidirectional: dto.bidirectional ?? false,
          keepCallAlive: dto.keepCallAlive ?? false,
          ...callbackValues(dto),
          extraHeaders: normalizeExtraHeaders(dto.extraHeaders),
        })
        .returning();
      return toPublicApplication(app, isWebsocket ? secret : undefined);
    } catch (e) {
      rethrowUniqueViolation(e, "application name already exists");
    }
  }

  async list(limit = 200): Promise<PublicApplication[]> {
    const rows = await this.db
      .select()
      .from(applications)
      .orderBy(asc(applications.createdAt))
      .limit(clampLimit(limit));
    return rows.map((a) => toPublicApplication(a));
  }

  /** Internal full row (encrypted secrets included) for call resolution. */
  async getEntity(id: string): Promise<Application> {
    const [app] = await this.db
      .select()
      .from(applications)
      .where(eq(applications.id, id))
      .limit(1);
    if (!app) throw new NotFoundException("application not found");
    return app;
  }

  async get(id: string): Promise<PublicApplication> {
    return toPublicApplication(await this.getEntity(id));
  }

  async update(
    id: string,
    dto: UpdateApplicationDto,
  ): Promise<PublicApplication> {
    const app = await this.getEntity(id);
    const patch: Partial<NewApplication> = {
      updatedAt: new Date(),
      ...callbackPatch(dto),
    };

    const targetType = app.targetType;
    const answerUrl = pick(dto.answerUrl, app.answerUrl);
    const contentType = pick(dto.contentType, app.contentType);
    const extraHeaders = pick(
      dto.extraHeaders,
      app.extraHeaders,
      normalizeExtraHeaders,
    );

    if (
      targetType === "sip" &&
      dto.contentType !== undefined &&
      dto.contentType !== null
    )
      throw new BadRequestException(
        "contentType is only for websocket applications",
      );

    // callbackSecret may be rotated but never cleared (the DTO rejects null).
    // An app without one can still be updated; its callbacks stay unsigned
    // until a secret is supplied.

    const uriProblem = answerUrlProblem(targetType, answerUrl, {
      allowInsecure: this.allowInsecureWs,
    });
    if (uriProblem) throw new BadRequestException(uriProblem);
    if (targetType === "websocket") {
      const ct = contentTypeProblem(contentType);
      if (ct) throw new BadRequestException(ct);
    }

    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.answerUrl !== undefined) patch.answerUrl = dto.answerUrl;
    if (dto.answerMethod !== undefined) patch.answerMethod = dto.answerMethod;
    if (dto.callbackSecret !== undefined)
      patch.callbackSecret = encryptSecret(dto.callbackSecret, this.key);
    if (dto.contentType !== undefined)
      patch.contentType = dto.contentType
        ? canonicalContentType(dto.contentType)
        : null;
    if (dto.bidirectional !== undefined)
      patch.bidirectional = dto.bidirectional;
    if (dto.keepCallAlive !== undefined)
      patch.keepCallAlive = dto.keepCallAlive;
    if (dto.extraHeaders !== undefined) patch.extraHeaders = extraHeaders;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    try {
      const [updated] = await this.db
        .update(applications)
        .set(patch)
        .where(eq(applications.id, id))
        .returning();
      return toPublicApplication(updated);
    } catch (e) {
      rethrowUniqueViolation(e, "application name already exists");
    }
  }

  async remove(id: string) {
    await this.getEntity(id);
    await this.db.delete(applications).where(eq(applications.id, id));
  }

  async addRoute(id: string, dto: AddRouteDto) {
    await this.getEntity(id);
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
