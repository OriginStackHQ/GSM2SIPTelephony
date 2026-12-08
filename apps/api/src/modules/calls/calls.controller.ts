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
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import { CALL_STATUSES, type CallStatus } from "@gsm2sip-telephony/database";
import { CurrentAccount } from "../../common/decorators/current-account.decorator.js";
import type { AccountContext } from "../accounts/account-context.js";
import { CreateCallDto, TransferCallDto } from "./dto/calls.dto.js";
import { StartRecordingDto } from "../recordings/dto/recordings.dto.js";
import { CallsService } from "./calls.service.js";

@ApiTags("calls")
@ApiSecurity("basic-auth")
@Controller("v1/calls")
export class CallsController {
  constructor(private readonly svc: CallsService) {}

  @Post()
  @HttpCode(201)
  create(
    @CurrentAccount() account: AccountContext,
    @Body() dto: CreateCallDto,
  ) {
    return this.svc.create(account.id, dto);
  }

  @Get()
  list(
    @CurrentAccount() account: AccountContext,
    @Query("status") status: string | undefined,
    @Query("limit", new ParseIntPipe({ optional: true }))
    limit: number | undefined,
    @Query("offset", new ParseIntPipe({ optional: true }))
    offset: number | undefined,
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

    return this.svc.list(
      account.id,
      status as CallStatus | "live" | undefined,
      limit,
      offset,
    );
  }

  @Get(":uuid")
  get(
    @CurrentAccount() account: AccountContext,
    @Param("uuid", ParseUUIDPipe) uuid: string,
    @Query("status") status?: string,
  ) {
    if (status !== undefined && status !== "live") {
      throw new BadRequestException("status must be live");
    }

    return this.svc.get(account.id, uuid, { live: status === "live" });
  }

  @Post(":uuid")
  @HttpCode(200)
  transfer(
    @CurrentAccount() account: AccountContext,
    @Param("uuid", ParseUUIDPipe) uuid: string,
    @Body() dto: TransferCallDto,
  ) {
    return this.svc.transfer(account.id, uuid, dto);
  }

  /** Plivo-shaped start-recording. */
  @Post(":uuid/record")
  @HttpCode(200)
  record(
    @CurrentAccount() account: AccountContext,
    @Param("uuid", ParseUUIDPipe) uuid: string,
    @Body() dto: StartRecordingDto,
  ) {
    return this.svc.startRecording(account.id, uuid, dto);
  }

  /** Stop every live recording of the call. */
  @Delete(":uuid/record")
  @HttpCode(204)
  stopRecord(
    @CurrentAccount() account: AccountContext,
    @Param("uuid", ParseUUIDPipe) uuid: string,
  ) {
    return this.svc.stopRecording(account.id, uuid);
  }

  @Delete(":uuid")
  @HttpCode(204)
  hangup(
    @CurrentAccount() account: AccountContext,
    @Param("uuid", ParseUUIDPipe) uuid: string,
  ) {
    return this.svc.hangup(account.id, uuid);
  }
}
