import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Query,
  Res,
} from "@nestjs/common";
import { ApiSecurity, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentAccount } from "../../common/decorators/current-account.decorator.js";
import type { AccountContext } from "../accounts/account-context.js";
import { ListRecordingsQueryDto } from "./dto/recordings.dto.js";
import { RecordingsService } from "./recordings.service.js";

@ApiTags("recordings")
@ApiSecurity("basic-auth")
@Controller("v1/recordings")
export class RecordingsController {
  constructor(private readonly svc: RecordingsService) {}

  @Get()
  list(
    @CurrentAccount() account: AccountContext,
    @Query() query: ListRecordingsQueryDto,
    @Query("limit", new ParseIntPipe({ optional: true }))
    limit?: number,
    @Query("offset", new ParseIntPipe({ optional: true }))
    offset?: number,
  ) {
    return this.svc.list(account.id, query, limit, offset);
  }

  @Get(":id")
  get(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.svc.get(account.id, id);
  }

  /** Redirects to a short-lived S3 download URL. */
  @Get(":id/stream")
  async stream(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const url = await this.svc.downloadUrl(account.id, id);
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, url);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(
    @CurrentAccount() account: AccountContext,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.svc.remove(account.id, id);
  }
}
