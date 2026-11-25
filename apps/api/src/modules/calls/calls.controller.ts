import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CALL_STATUSES, type CallStatus } from "@gsm2sip-telephony/database";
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
    @Query("limit", new ParseIntPipe({ optional: true }))
    limit: number | undefined,
    @Query("status") status: string | undefined,
    @Query("cursor") cursor: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (
      status !== undefined &&
      status !== "live" &&
      !CALL_STATUSES.includes(status as CallStatus)
    ) {
      throw new BadRequestException(
        `status must be one of ${[...CALL_STATUSES, "live"].join(", ")}`,
      );
    }

    const page = await this.svc.list(
      limit,
      status as CallStatus | "live" | undefined,
      cursor,
    );
    if (page.nextCursor) res.setHeader("X-Next-Cursor", page.nextCursor);
    return page.data;
  }

  @Get(":uuid")
  get(
    @Param("uuid", ParseUUIDPipe) uuid: string,
    @Query("status") status?: string,
  ) {
    if (status !== undefined && status !== "live") {
      throw new BadRequestException("status must be live");
    }

    return this.svc.get(uuid, { live: status === "live" });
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
