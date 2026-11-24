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
import {
  AddRouteDto,
  CreateApplicationDto,
  UpdateApplicationDto,
} from "./dto/applications.dto.js";
import { ApplicationsService } from "./applications.service.js";

@ApiTags("applications")
@ApiSecurity("api-key")
@Controller("v1/applications")
export class ApplicationsController {
  constructor(private readonly svc: ApplicationsService) {}

  @Post() create(@Body() dto: CreateApplicationDto) {
    return this.svc.create(dto);
  }
  @Get() list(
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    return this.svc.list(limit);
  }
  @Get(":id") get(@Param("id", ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @Patch(":id")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateApplicationDto,
  ) {
    return this.svc.update(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.svc.remove(id);
  }

  @Get(":id/routes") routes(@Param("id", ParseUUIDPipe) id: string) {
    return this.svc.listRoutes(id);
  }

  @Post(":id/routes")
  addRoute(@Param("id", ParseUUIDPipe) id: string, @Body() dto: AddRouteDto) {
    return this.svc.addRoute(id, dto);
  }

  @Delete(":id/routes")
  @HttpCode(204)
  removeRoute(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("msisdn") msisdn: string,
    @Query("direction") direction: string,
  ) {
    return this.svc.removeRoute(id, msisdn, direction);
  }
}
