import { Module } from "@nestjs/common";
import { HttpClientModule } from "@nestjs/http-client";
import { WebhooksService } from "./webhooks.service.js";

@Module({
  imports: [
    HttpClientModule.register({
      name: "webhooks",
      // The outbox owns retries; one attempt per delivery.
      retry: false,
      redirect: "error",
      timeout: "5s",
      throwOnHttpError: false,
    }),
  ],
  providers: [WebhooksService],
  exports: [WebhooksService],
})
export class WebhooksModule {}
