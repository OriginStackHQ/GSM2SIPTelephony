import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Patch,
  Post,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Public } from "../../common/decorators/public.decorator.js";
import { CurrentAccount } from "../../common/decorators/current-account.decorator.js";
import { AppConfig } from "../../config/configuration.js";
import type { AccountContext } from "./account-context.js";
import { AccountsService } from "./accounts.service.js";
import { CreateAccountDto, UpdateAccountDto } from "./dto/accounts.dto.js";

const rate = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const signupThrottle = {
  default: {
    // Resolved per request so values from `.env` (loaded by ConfigModule after
    // this file is imported) are honoured, not just process-level env vars.
    limit: () => rate(process.env.SIGNUP_RATE_LIMIT, 5),
    ttl: () => rate(process.env.SIGNUP_RATE_TTL_MS, 3_600_000),
  },
};

@ApiTags("accounts")
@ApiSecurity("basic-auth")
@Controller("v1/accounts")
export class AccountsController {
  constructor(
    private readonly svc: AccountsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /** Public signup: returns the credentials and callback secret only once. */
  @Public()
  @Post()
  @Throttle(signupThrottle)
  async create(@Body() dto: CreateAccountDto) {
    if (!this.config.getOrThrow("signup.enabled", { infer: true }))
      throw new ForbiddenException("signup is disabled");
    const { account, authToken, callbackSecret } = await this.svc.create(dto);
    return { ...account, authToken, callbackSecret };
  }

  @Get("me")
  me(@CurrentAccount() account: AccountContext) {
    return this.svc.get(account.id);
  }

  @Patch("me")
  update(
    @CurrentAccount() account: AccountContext,
    @Body() dto: UpdateAccountDto,
  ) {
    return this.svc.update(account.id, dto);
  }

  @Post("me/token")
  @HttpCode(200)
  async rotateToken(@CurrentAccount() account: AccountContext) {
    return { authToken: await this.svc.rotateToken(account.id) };
  }

  @Post("me/callback-secret")
  @HttpCode(200)
  async rotateCallbackSecret(@CurrentAccount() account: AccountContext) {
    return { callbackSecret: await this.svc.rotateCallbackSecret(account.id) };
  }

  @Post("me/close")
  @HttpCode(200)
  close(@CurrentAccount() account: AccountContext) {
    return this.svc.close(account.id);
  }
}
