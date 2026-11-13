import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { lt } from "drizzle-orm";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { calls, messages } from "@gsm2sip-telephony/database";
import { AppConfig } from "../../config/configuration.js";

/** CDR retention (PLAN M8). Days <= 0 keeps records forever. */
@Injectable()
export class RetentionService {
  private readonly log = new Logger(RetentionService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  @Cron("15 3 * * *")
  async purge() {
    const cutoff = (days: number) => new Date(Date.now() - days * 86_400_000);
    const cd = this.config.getOrThrow("retention.callDays", { infer: true });
    const md = this.config.getOrThrow("retention.messageDays", { infer: true });
    if (cd > 0) {
      const purged = await this.db
        .delete(calls)
        .where(lt(calls.startedAt, cutoff(cd)))
        .returning({ uuid: calls.uuid });
      this.log.log(`purged ${purged.length} call record(s) older than ${cd} d`);
    }
    if (md > 0) {
      const purged = await this.db
        .delete(messages)
        .where(lt(messages.createdAt, cutoff(md)))
        .returning({ uuid: messages.uuid });
      this.log.log(`purged ${purged.length} message(s) older than ${md} d`);
    }
  }
}
