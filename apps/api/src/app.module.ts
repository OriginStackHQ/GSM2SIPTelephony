import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { ApiKeyGuard } from "./common/guards/api-key.guard.js";
import { SnakeCaseInterceptor } from "./common/interceptors/snake-case.interceptor.js";
import configuration from "./config/configuration.js";
import { DatabaseModule } from "./database/database.module.js";
import { ApplicationsModule } from "./modules/applications/applications.module.js";
import { AriModule } from "./modules/ari/ari.module.js";
import { CallsModule } from "./modules/calls/calls.module.js";
import { GatewaysModule } from "./modules/gateways/gateways.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MessagesModule } from "./modules/messages/messages.module.js";
import { NumbersModule } from "./modules/numbers/numbers.module.js";
import { RetentionModule } from "./modules/retention/retention.module.js";
import { WebhooksModule } from "./modules/webhooks/webhooks.module.js";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    // Control-owned and Asterisk `ps_*` tables are created by the one-shot
    // `db-migrate` service (`packages/database/migrations`), not by this app.
    DatabaseModule,
    AriModule,
    WebhooksModule,
    GatewaysModule,
    NumbersModule,
    ApplicationsModule,
    CallsModule,
    MessagesModule,
    RetentionModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: ApiKeyGuard },
    { provide: APP_INTERCEPTOR, useClass: SnakeCaseInterceptor },
  ],
})
export class AppModule {}
