import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { timingSafeEqual } from "crypto";
import { IS_PUBLIC } from "../decorators/public.decorator.js";
import { AppConfig } from "../../config/configuration.js";

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly key: string;

  constructor(
    private readonly reflector: Reflector,
    config: ConfigService<AppConfig, true>,
  ) {
    this.key = config.getOrThrow("apiKey", { infer: true });
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
        ctx.getHandler(),
        ctx.getClass(),
      ])
    )
      return true;

    const req = ctx.switchToHttp().getRequest();
    const bearer = String(req.headers["authorization"] ?? "").replace(
      /^Bearer\s+/i,
      "",
    );
    const given = String(req.headers["x-api-key"] ?? bearer);
    const a = Buffer.from(given);
    const b = Buffer.from(this.key);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      throw new UnauthorizedException("invalid API key");
    return true;
  }
}
