import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { OutboxDeadLetters, OutboxInbox } from "@nestjs/outbox";
import { AppConfig } from "../../config/configuration.js";

/**
 * Keeps the outbox's consumer inbox and dead-letter table bounded. The inbox is what
 * recognizes a redelivery, so it must outlive the longest retry/requeue window; the
 * dead letters are kept only long enough for someone to inspect or requeue them.
 */
@Injectable()
export class OutboxRetentionService {
  private readonly log = new Logger(OutboxRetentionService.name);

  constructor(
    private readonly inbox: OutboxInbox,
    private readonly deadLetters: OutboxDeadLetters,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Cron("30 3 * * *", { waitForCompletion: true })
  async purge() {
    const deadDays = this.config.getOrThrow("retention.outboxDeadLetterDays", {
      infer: true,
    });
    const inboxDays = this.config.getOrThrow("retention.outboxInboxDays", {
      infer: true,
    });

    if (deadDays > 0) {
      const purged = await this.deadLetters.purge({
        failedBefore: new Date(Date.now() - deadDays * 86_400_000),
      });
      if (purged)
        this.log.log(
          `purged ${purged} outbox dead letter(s) older than ${deadDays} d`,
        );
    }

    if (inboxDays > 0) {
      const pruned = await this.inbox.prune(`${inboxDays}d`);
      if (pruned)
        this.log.log(
          `pruned ${pruned} outbox inbox record(s) older than ${inboxDays} d`,
        );
    }
  }
}
