import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { cleanupOpenApiDoc } from "nestjs-zod";
import { AppModule } from "./app.module.js";
import { AppLogger } from "./common/logging/app-logger.js";
import { AppConfig } from "./config/configuration.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get<ConfigService<AppConfig, true>>(ConfigService);
  app.useLogger(
    new AppLogger({ json: config.getOrThrow("logging.json", { infer: true }) }),
  );
  app.flushLogs();
  app.enableShutdownHooks();

  const doc = cleanupOpenApiDoc(
    SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle("GSM2SIP Telephony")
        .setVersion("0.1")
        .addApiKey(
          { type: "apiKey", name: "X-API-Key", in: "header" },
          "api-key",
        )
        .build(),
    ),
  );
  SwaggerModule.setup("docs", app, doc);

  const port = config.getOrThrow("port", { infer: true });
  await app.listen(port, "0.0.0.0");
  new Logger("Bootstrap").log(`control API on :${port} (docs at /docs)`);
}

bootstrap().catch((e) => {
  new Logger("Bootstrap").error(`startup failed: ${(e as Error).message}`);
  process.exit(1);
});
