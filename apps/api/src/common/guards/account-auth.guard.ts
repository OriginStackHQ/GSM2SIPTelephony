import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC } from "../decorators/public.decorator.js";
import { AccountsService } from "../../modules/accounts/accounts.service.js";
import type { AccountContext } from "../../modules/accounts/account-context.js";

const CHALLENGE = 'Basic realm="gsm2sip"';

/**
 * Plivo-style HTTP Basic auth: `auth_id:auth_token`. Global guard; `@Public()`
 * routes bypass it. Every failure uses the same `401` message so callers cannot
 * distinguish an unknown `auth_id` from a wrong token or a suspended account.
 */
@Injectable()
export class AccountAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accounts: AccountsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
        ctx.getHandler(),
        ctx.getClass(),
      ])
    )
      return true;

    const http = ctx.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();
    const reject = (): never => {
      res.setHeader("WWW-Authenticate", CHALLENGE);
      throw new UnauthorizedException("invalid credentials");
    };

    const header = String(req.headers["authorization"] ?? "");
    const [scheme, value] = header.split(/\s+/);
    if (scheme.toLowerCase() !== "basic" || !value) return reject();

    let decoded: string;
    try {
      decoded = Buffer.from(value, "base64").toString("utf8");
    } catch {
      return reject();
    }
    const separator = decoded.indexOf(":");
    if (separator <= 0 || separator === decoded.length - 1) return reject();

    const authId = decoded.slice(0, separator);
    const token = decoded.slice(separator + 1);
    const account = await this.accounts.verifyCredentials(authId, token);
    if (!account) return reject();

    const context: AccountContext = {
      id: account.id,
      authId: account.authId,
      name: account.name,
    };
    req.account = context;
    req.accountId = account.id;
    void this.accounts.touchLastUsed(account.id);
    return true;
  }
}
