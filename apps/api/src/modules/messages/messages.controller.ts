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
import { SendMessageDto } from "./dto/messages.dto.js";
import { MessagesService } from "./messages.service.js";

@ApiSecurity("api-key")
@Controller("v1/messages")
export class MessagesController {
  constructor(private readonly svc: MessagesService) {}

  @Post()
  @HttpCode(202)
  send(@Body() dto: SendMessageDto) {
    return this.svc.send(dto);
  }

  @Get()
  list(
    @Query("direction") direction?: string,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    return this.svc.list(direction, limit);
  }

  @Get(":uuid") get(@Param("uuid", ParseUUIDPipe) uuid: string) {
    return this.svc.get(uuid);
  }
}
