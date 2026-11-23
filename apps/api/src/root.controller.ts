import { Controller, Get } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Public } from "./common/decorators/public.decorator.js";

/**
 * Unauthenticated landing endpoint so `GET /` answers with where to go next
 * instead of a bare 404. Kept public like `/health`; it exposes no state.
 */
@ApiTags("root")
@ApiOkResponse({
  schema: {
    example: {
      name: "GSM2SIP Telephony",
      status: "ok",
      docs: "/docs",
      health: "/health",
      api: "/v1",
    },
  },
})
@Public()
@SkipThrottle()
@Controller()
export class RootController {
  @Get()
  root() {
    return {
      name: "GSM2SIP Telephony",
      status: "ok",
      docs: "/docs",
      health: "/health",
      api: "/v1",
    };
  }
}
