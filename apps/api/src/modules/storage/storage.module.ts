import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AppConfig } from "../../config/configuration.js";
import { S3ObjectStorage } from "./s3-storage.js";
import { OBJECT_STORAGE } from "./storage.service.js";

/** Global so every module that stores or deletes files shares one client. */
@Global()
@Module({
  providers: [
    {
      provide: OBJECT_STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) =>
        new S3ObjectStorage(config.getOrThrow("storage", { infer: true })),
    },
  ],
  exports: [OBJECT_STORAGE],
})
export class StorageModule {}
