import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { timingSafeEqual } from "crypto";
import { AppConfig } from "../../config/configuration.js";

/** Service-to-service guard for the edge (`x-edge-token`), never the public API key. */
@Injectable()
export class MediaEdgeGuard implements CanActivate {
  private readonly token: string;

  constructor(config: ConfigService<AppConfig, true>) {
    this.token = config.getOrThrow("mediaEdge.token", { infer: true });
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.token) throw new UnauthorizedException("edge is not configured");
    const req = ctx.switchToHttp().getRequest();
    const given = Buffer.from(String(req.headers["x-edge-token"] ?? ""));
    const expected = Buffer.from(this.token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      throw new UnauthorizedException("invalid edge token");
    return true;
  }
}
