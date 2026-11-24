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
import { CreateGatewayDto, UpdateGatewayDto } from "./dto/gateways.dto.js";
import { GatewaysService } from "./gateways.service.js";

@ApiTags("gateways")
@ApiSecurity("api-key")
@Controller("v1/gateways")
export class GatewaysController {
  constructor(private readonly svc: GatewaysService) {}

  @Post() create(@Body() dto: CreateGatewayDto) {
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
    @Body() dto: UpdateGatewayDto,
  ) {
    return this.svc.update(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.svc.remove(id);
  }
}
