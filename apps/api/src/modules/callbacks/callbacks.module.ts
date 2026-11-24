import { Module } from "@nestjs/common";
import { HttpClientModule } from "@nestjs/http-client";
import { CallbackSigner } from "./callback-signer.js";
import { CallbacksService } from "./callbacks.service.js";

@Module({
  imports: [
    HttpClientModule.register({
      name: "callbacks",
      // The Answer URL is one attempt; fire-and-forget callbacks opt into
      // retries per request.
      retry: false,
      redirect: "error",
      timeout: "5s",
    }),
  ],
  providers: [CallbackSigner, CallbacksService],
  exports: [CallbackSigner, CallbacksService],
})
export class CallbacksModule {}
