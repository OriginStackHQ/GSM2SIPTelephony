import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CALL_STATUSES, type CallStatus } from "@gsm2sip-telephony/database";
import { enumValues } from "../../common/utils/enum-values.js";
import { CreateCallDto, TransferCallDto } from "./dto/calls.dto.js";
import { CallsService } from "./calls.service.js";

@ApiTags("calls")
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
  async list(
    @Query("limit", new ParseIntPipe({ optional: true })) limit: number | undefined,
    @Query(
      "status",
      new ParseEnumPipe(enumValues(CALL_STATUSES), { optional: true }),
    )
    status: CallStatus | undefined,
    @Query("cursor") cursor: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const page = await this.svc.list(limit, status, cursor);
    if (page.nextCursor) res.setHeader("X-Next-Cursor", page.nextCursor);
    return page.data;
  }

  @Get(":uuid") get(@Param("uuid", ParseUUIDPipe) uuid: string) {
    return this.svc.get(uuid);
  }

  @Post(":uuid")
  @HttpCode(200)
  transfer(
    @Param("uuid", ParseUUIDPipe) uuid: string,
    @Body() dto: TransferCallDto,
  ) {
    return this.svc.transfer(uuid, dto);
  }

  @Delete(":uuid")
  @HttpCode(204)
  hangup(@Param("uuid", ParseUUIDPipe) uuid: string) {
    return this.svc.hangup(uuid);
  }
}
