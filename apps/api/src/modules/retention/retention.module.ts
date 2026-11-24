import { Module } from "@nestjs/common";
import { OutboxRetentionService } from "./outbox-retention.service.js";
import { RetentionService } from "./retention.service.js";

@Module({ providers: [RetentionService, OutboxRetentionService] })
export class RetentionModule {}
