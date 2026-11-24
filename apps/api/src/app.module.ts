import { MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD, APP_PIPE } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { OutboxModule, OutboxStorage } from "@nestjs/outbox";
import { fromDrizzle, PostgresOutboxStore } from "@nestjs/outbox/postgres";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { ZodValidationPipe } from "nestjs-zod";
import { ApiKeyGuard } from "./common/guards/api-key.guard.js";
import { RequestIdMiddleware } from "./common/logging/request-id.middleware.js";
import configuration from "./config/configuration.js";
import { envSchema } from "./config/env.validation.js";
import {
  DatabaseModule,
  DRIZZLE_DB,
  type Database,
} from "./database/database.module.js";
import { ApplicationsModule } from "./modules/applications/applications.module.js";
import { AriModule } from "./modules/ari/ari.module.js";
import { CallsModule } from "./modules/calls/calls.module.js";
import { GatewaysModule } from "./modules/gateways/gateways.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MessagesModule } from "./modules/messages/messages.module.js";
import { MediaGrantsModule } from "./modules/media-grants/media-grants.module.js";
import { NumbersModule } from "./modules/numbers/numbers.module.js";
import { RetentionModule } from "./modules/retention/retention.module.js";
import { WebhooksModule } from "./modules/webhooks/webhooks.module.js";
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
    // Webhooks are written in the same transaction as the call/message row and
    // relayed from `nest_outbox`; the migration owns the schema (migrate: false).
    OutboxModule.forRoot({
      relay: {
        enabled: true,
        pollInterval: "1s",
        lease: "30s",
        publishTimeout: "5s",
      },
      retry: {
        attempts: 3,
        backoff: { delay: "1s", factor: 4, maxDelay: "4s" },
      },
    }),
    AriModule,
    WebhooksModule,
    GatewaysModule,
    NumbersModule,
    ApplicationsModule,
    CallsModule,
    MessagesModule,
    MediaGrantsModule,
    RetentionModule,
    HealthModule,
  ],
  providers: [
    // The outbox store registers itself with OutboxStorage; `migrate: false`
    // keeps DDL in `packages/database/migrations` (the db-migrate service).
    {
      provide: PostgresOutboxStore,
      inject: [DRIZZLE_DB, OutboxStorage],
      useFactory: (db: Database, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          { executor: fromDrizzle(db), migrate: false },
          storage,
        ),
    },
    // Global pipes/guards as providers, so they also apply to apps created in
    // tests (the docs' recommended pattern) instead of only in main.ts.
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: ApiKeyGuard },
  ],
  controllers: [RootController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // `{*splat}` is path-to-regexp v8's catch-all (Nest 12); a bare `*` throws.
    consumer.apply(RequestIdMiddleware).forRoutes("{*splat}");
  }
}
