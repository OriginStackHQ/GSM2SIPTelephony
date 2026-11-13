import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiSecurity } from "@nestjs/swagger";
import { CreateNumberDto, UpdateNumberDto } from "./dto/numbers.dto.js";
import { NumbersService } from "./numbers.service.js";

@ApiSecurity("api-key")
@Controller("v1/numbers")
export class NumbersController {
  constructor(private readonly svc: NumbersService) {}

  @Post() create(@Body() dto: CreateNumberDto) {
    return this.svc.create(dto);
  }
  @Get() list(
    @Query("gateway_id") gatewayId?: string,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    return this.svc.list(gatewayId, limit);
  }
  @Get(":msisdn") get(@Param("msisdn") msisdn: string) {
    return this.svc.get(msisdn);
  }

  @Patch(":msisdn") update(
    @Param("msisdn") msisdn: string,
    @Body() dto: UpdateNumberDto,
  ) {
    return this.svc.update(msisdn, dto);
  }

  @Delete(":msisdn") @HttpCode(204) remove(@Param("msisdn") msisdn: string) {
    return this.svc.remove(msisdn);
  }
}
