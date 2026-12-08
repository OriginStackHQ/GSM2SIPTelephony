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
import {
  AddRouteDto,
  CreateApplicationDto,
  UpdateApplicationDto,
} from "./dto/applications.dto.js";
import { ApplicationsService } from "./applications.service.js";

@ApiTags("applications")
@ApiSecurity("basic-auth")
@Controller("v1/applications")
export class ApplicationsController {
  constructor(private readonly svc: ApplicationsService) {}

  @Post() create(
    @CurrentAccount() account: AccountContext,
    @Body() dto: CreateApplicationDto,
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
    @Body() dto: UpdateApplicationDto,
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

  @Get(":id/routes") routes(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    @Query("offset", new ParseIntPipe({ optional: true })) offset?: number,
  ) {
    return this.svc.listRoutes(account.id, id, limit, offset);
  }

  @Post(":id/routes")
  addRoute(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AddRouteDto,
  ) {
    return this.svc.addRoute(account.id, id, dto);
  }

  @Delete(":id/routes")
  @HttpCode(204)
  removeRoute(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("msisdn") msisdn: string,
    @Query("direction") direction: string,
  ) {
    return this.svc.removeRoute(account.id, id, msisdn, direction);
  }
}
