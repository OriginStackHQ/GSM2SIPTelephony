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
import { CreateGatewayDto, UpdateGatewayDto } from "./dto/gateways.dto.js";
import { GatewaysService } from "./gateways.service.js";

@ApiTags("gateways")
@ApiSecurity("basic-auth")
@Controller("v1/gateways")
export class GatewaysController {
  constructor(private readonly svc: GatewaysService) {}

  @Post() create(
    @CurrentAccount() account: AccountContext,
    @Body() dto: CreateGatewayDto,
  ) {
    return this.svc.create(account.id, dto);
  }
  @Get() list(
    @CurrentAccount() account: AccountContext,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    @Query("offset", new ParseIntPipe({ optional: true })) offset?: number,
  ) {
    return this.svc.list(account.id, limit, offset);
  }
  @Get(":id") get(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.svc.get(account.id, id);
  }

  @Patch(":id")
  update(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateGatewayDto,
  ) {
    return this.svc.update(account.id, id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.svc.remove(account.id, id);
  }
}
