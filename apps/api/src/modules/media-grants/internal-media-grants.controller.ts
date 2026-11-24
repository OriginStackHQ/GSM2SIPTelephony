import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { Public } from "../../common/decorators/public.decorator.js";
import { MediaEdgeGuard } from "../../common/guards/media-edge.guard.js";
import { MediaGrantsService } from "./media-grants.service.js";

const redeemSchema = z.strictObject({ callId: z.uuid() });
class RedeemDto extends createZodDto(redeemSchema) {}

@ApiExcludeController()
@Public()
@SkipThrottle()
@UseGuards(MediaEdgeGuard)
@Controller("internal/media-grants")
export class InternalMediaGrantsController {
  constructor(private readonly grants: MediaGrantsService) {}

  @Post(":id/redeem")
  @HttpCode(200)
  async redeem(@Param("id", ParseUUIDPipe) id: string, @Body() dto: RedeemDto) {
    const g = await this.grants.redeem(id, dto.callId);
    return {
      callId: g.callUuid,
      applicationId: g.applicationId,
      uri: g.uri,
      extraHeaders: g.extraHeaders,
      contentType: g.contentType,
      codec: g.codec,
      bidirectional: g.bidirectional,
      keepCallAlive: g.keepCallAlive,
      statusCallbackUrl: g.statusCallbackUrl,
      statusCallbackMethod: g.statusCallbackMethod,
      statusCallbackSecret: g.statusCallbackSecret,
    };
  }
}
