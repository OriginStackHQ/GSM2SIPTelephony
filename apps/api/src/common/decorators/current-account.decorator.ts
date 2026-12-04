import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from "@nestjs/common";
import type { AccountContext } from "../../modules/accounts/account-context.js";

/** Injects the account attached by `AccountAuthGuard`. */
export const CurrentAccount = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AccountContext => {
    const req = ctx.switchToHttp().getRequest();
    if (!req.account) throw new UnauthorizedException("invalid credentials");
    return req.account as AccountContext;
  },
);
