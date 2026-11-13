import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";
import { ApiSecurity } from "@nestjs/swagger";
import { CallActionDto, CreateCallDto } from "./dto/calls.dto.js";
import { CallsService } from "./calls.service.js";

@ApiSecurity("api-key")
@Controller("v1/calls")
export class CallsController {
  constructor(private readonly svc: CallsService) {}

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateCallDto) {
    return this.svc.create(dto);
  }

  @Get()
  list(
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    @Query("status") status?: string,
  ) {
    return this.svc.list(limit, status);
  }

  @Get(":uuid") get(@Param("uuid", ParseUUIDPipe) uuid: string) {
    return this.svc.get(uuid);
  }

  @Post(":uuid")
  @HttpCode(200)
  act(@Param("uuid", ParseUUIDPipe) uuid: string, @Body() dto: CallActionDto) {
    return this.svc.act(uuid, dto);
  }
}
