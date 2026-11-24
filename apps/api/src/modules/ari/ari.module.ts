import { Global, Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { HttpClientModule } from "@nestjs/http-client";
import { AppConfig } from "../../config/configuration.js";
import { AriClient } from "./ari.client.js";
import { AriEventsService } from "./ari-events.service.js";

@Global()
@Module({
  imports: [
    HttpClientModule.registerAsync({
      name: "ari",
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => {
        const user = config.getOrThrow("ari.user", { infer: true });
        const password = config.getOrThrow("ari.password", { infer: true });
        return {
          baseUrl: `${config.getOrThrow("ari.url", { infer: true })}/ari`,
          headers: {
            Authorization:
              "Basic " + Buffer.from(`${user}:${password}`).toString("base64"),
          },
          timeout: "10s",
          // ARI calls are stateful (originate, answer, bridge, sendMessage);
          // repeating one can create a second call or SMS.
          retry: false,
          redirect: "error",
        };
      },
    }),
  ],
  providers: [AriClient, AriEventsService],
  exports: [AriClient, AriEventsService],
})
export class AriModule {}
