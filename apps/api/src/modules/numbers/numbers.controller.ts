import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import { CurrentAccount } from "../../common/decorators/current-account.decorator.js";
import type { AccountContext } from "../accounts/account-context.js";
import { CreateNumberDto, UpdateNumberDto } from "./dto/numbers.dto.js";
import { NumbersService } from "./numbers.service.js";

@ApiTags("numbers")
@ApiSecurity("basic-auth")
@Controller("v1/numbers")
export class NumbersController {
  constructor(private readonly svc: NumbersService) {}

  @Post() create(
    @CurrentAccount() account: AccountContext,
    @Body() dto: CreateNumberDto,
  ) {
    return this.svc.create(account.id, dto);
  }
  @Get() list(
    @CurrentAccount() account: AccountContext,
    @Query("gatewayId", new ParseUUIDPipe({ optional: true }))
    gatewayId?: string,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    @Query("offset", new ParseIntPipe({ optional: true })) offset?: number,
  ) {
    return this.svc.list(account.id, gatewayId, limit, offset);
  }
  @Get(":msisdn") get(
    @CurrentAccount() account: AccountContext,
    @Param("msisdn") msisdn: string,
  ) {
    return this.svc.get(account.id, msisdn);
  }

  @Patch(":msisdn") update(
    @CurrentAccount() account: AccountContext,
    @Param("msisdn") msisdn: string,
    @Body() dto: UpdateNumberDto,
  ) {
    return this.svc.update(account.id, msisdn, dto);
  }

  @Delete(":msisdn") @HttpCode(204) remove(
    @CurrentAccount() account: AccountContext,
    @Param("msisdn") msisdn: string,
  ) {
    return this.svc.remove(account.id, msisdn);
  }
}
