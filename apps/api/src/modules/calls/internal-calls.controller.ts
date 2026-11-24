import {
  Body,
  Controller,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { z } from "zod";
import { createZodDto } from "nestjs-zod";
import { eq } from "drizzle-orm";
import { calls, type CallStatus } from "@gsm2sip-telephony/database";
import { Public } from "../../common/decorators/public.decorator.js";
import { MediaEdgeGuard } from "../../common/guards/media-edge.guard.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { AriClient } from "../ari/ari.client.js";
import { CallSessions } from "./call-sessions.js";

const dtmfSchema = z.strictObject({
  digits: z.string().regex(/^[0-9*#A-Da-d]{1,64}$/, "invalid DTMF digits"),
});
class DtmfDto extends createZodDto(dtmfSchema) {}

const LIVE: CallStatus[] = ["queued", "ringing", "in-progress"];

/** Edge-only bridge to ARI, so the edge never holds ARI credentials. */
@ApiExcludeController()
@Public()
@SkipThrottle()
@UseGuards(MediaEdgeGuard)
@Controller("internal/calls")
export class InternalCallsController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly sessions: CallSessions,
    private readonly ari: AriClient,
  ) {}

  @Post(":callId/dtmf")
  @HttpCode(204)
  async dtmf(
    @Param("callId", ParseUUIDPipe) callId: string,
    @Body() dto: DtmfDto,
  ): Promise<void> {
    const [call] = await this.db
      .select({ status: calls.status })
      .from(calls)
      .where(eq(calls.uuid, callId))
      .limit(1);
    const session = this.sessions.get(callId);
    if (!call || !LIVE.includes(call.status) || !session)
      throw new NotFoundException("call is not live");
    await this.ari.sendDtmf(session.gsmChannelId, dto.digits);
  }
}
