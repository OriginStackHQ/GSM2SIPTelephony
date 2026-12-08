import { MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD, APP_PIPE } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { ZodValidationPipe } from "nestjs-zod";
import { AccountAuthGuard } from "./common/guards/account-auth.guard.js";
import { RequestIdMiddleware } from "./common/logging/request-id.middleware.js";
import configuration from "./config/configuration.js";
import { envSchema } from "./config/env.validation.js";
import { DatabaseModule } from "./database/database.module.js";
import { AccountsModule } from "./modules/accounts/accounts.module.js";
import { ApplicationsModule } from "./modules/applications/applications.module.js";
import { AriModule } from "./modules/ari/ari.module.js";
import { CallsModule } from "./modules/calls/calls.module.js";
import { GatewaysModule } from "./modules/gateways/gateways.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MessagesModule } from "./modules/messages/messages.module.js";
import { MediaGrantsModule } from "./modules/media-grants/media-grants.module.js";
import { NumbersModule } from "./modules/numbers/numbers.module.js";
import { RecordingsModule } from "./modules/recordings/recordings.module.js";
import { RetentionModule } from "./modules/retention/retention.module.js";
import { StorageModule } from "./modules/storage/storage.module.js";
import { RootController } from "./root.controller.js";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      // Validate the environment at module load (Standard Schema), and cache
      // the resolved values because ConfigService#get reads them often.
      validationSchema: envSchema,
      cache: true,
    }),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    // Control-owned and Asterisk `ps_*` tables are created by the one-shot
    // `db-migrate` service (`packages/database/migrations`), not by this app.
    DatabaseModule,
    AccountsModule,
    AriModule,
    GatewaysModule,
    NumbersModule,
    ApplicationsModule,
    CallsModule,
    MessagesModule,
    MediaGrantsModule,
    RecordingsModule,
    StorageModule,
    RetentionModule,
    HealthModule,
  ],
  providers: [
    // Global pipes/guards as providers, so they also apply to apps created in
    // tests (the docs' recommended pattern) instead of only in main.ts.
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AccountAuthGuard },
  ],
  controllers: [RootController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // `{*splat}` is path-to-regexp v8's catch-all (Nest 12); a bare `*` throws.
    consumer.apply(RequestIdMiddleware).forRoutes("{*splat}");
  }
}
