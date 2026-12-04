import {
  Body,
  Controller,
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
import {
  MESSAGE_DIRECTIONS,
  type MessageDirection,
} from "@gsm2sip-telephony/database";
import { CurrentAccount } from "../../common/decorators/current-account.decorator.js";
import { enumValues } from "../../common/utils/enum-values.js";
import type { AccountContext } from "../accounts/account-context.js";
import { SendMessageDto } from "./dto/messages.dto.js";
import { MessagesService } from "./messages.service.js";

@ApiTags("messages")
@ApiSecurity("basic-auth")
@Controller("v1/messages")
export class MessagesController {
  constructor(private readonly svc: MessagesService) {}

  @Post()
  @HttpCode(202)
  send(@CurrentAccount() account: AccountContext, @Body() dto: SendMessageDto) {
    return this.svc.send(account.id, dto);
  }

  @Get()
  async list(
    @CurrentAccount() account: AccountContext,
    @Query(
      "direction",
      new ParseEnumPipe(enumValues(MESSAGE_DIRECTIONS), { optional: true }),
    )
    direction: MessageDirection | undefined,
    @Query("limit", new ParseIntPipe({ optional: true }))
    limit: number | undefined,
    @Query("cursor") cursor: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const page = await this.svc.list(account.id, direction, limit, cursor);
    if (page.nextCursor) res.setHeader("X-Next-Cursor", page.nextCursor);
    return page.data;
  }

  @Get(":uuid") get(
    @CurrentAccount() account: AccountContext,
    @Param("uuid", ParseUUIDPipe) uuid: string,
  ) {
    return this.svc.get(account.id, uuid);
  }
}
