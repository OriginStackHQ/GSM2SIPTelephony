import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { eq } from "drizzle-orm";
import { isUniqueViolation } from "../../common/utils/pg-errors.js";
import {
  encryptSecret,
  decryptSecret,
  deriveKey,
} from "../../common/utils/secret-box.js";
import {
  InjectDrizzle,
  type Database,
} from "../../database/database.module.js";
import { accounts, gateways, type Account } from "@gsm2sip-telephony/database";
import { AppConfig } from "../../config/configuration.js";
import {
  DUMMY_TOKEN_HASH,
  generateAuthId,
  generateAuthToken,
  generateCallbackSecret,
  hashToken,
  verifyTokenHash,
} from "./account-credentials.js";
import { CreateAccountDto, UpdateAccountDto } from "./dto/accounts.dto.js";

/** Fields safe to return from the API: never the token hash or callback secret. */
export interface PublicAccount {
  id: string;
  authId: string;
  name: string;
  email: string;
  status: Account["status"];
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatedAccount {
  account: PublicAccount;
  authToken: string;
  callbackSecret: string;
}

const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;

function publicView(account: Account): PublicAccount {
  return {
    id: account.id,
    authId: account.authId,
    name: account.name,
    email: account.email,
    status: account.status,
    lastUsedAt: account.lastUsedAt,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

/** Walk Drizzle's cause chain to the pg constraint name. */
function constraintName(e: unknown): string | undefined {
  let current: unknown = e;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") return undefined;
    const name = (current as { constraint?: unknown }).constraint;
    if (typeof name === "string") return name;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

@Injectable()
export class AccountsService {
  private readonly key: Buffer;
  private readonly lastUsedAt = new Map<string, number>();

  constructor(
    @InjectDrizzle() private readonly db: Database,
    config: ConfigService<AppConfig, true>,
  ) {
    this.key = deriveKey(
      config.getOrThrow("security.credentialKey", { infer: true }),
    );
  }

  async create(dto: CreateAccountDto): Promise<CreatedAccount> {
    const authToken = generateAuthToken();
    const callbackSecret = generateCallbackSecret();
    const email = normalizeEmail(dto.email);
    const authTokenHash = hashToken(authToken);
    const callbackSecretEnc = encryptSecret(callbackSecret, this.key);

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const [account] = await this.db
          .insert(accounts)
          .values({
            authId: generateAuthId(),
            authTokenHash,
            name: dto.name,
            email,
            callbackSecretEnc,
          })
          .returning();
        return { account: publicView(account), authToken, callbackSecret };
      } catch (e) {
        if (constraintName(e) === "accounts_email_key")
          throw new ConflictException("email already exists");
        // Only an auth_id collision is retryable; anything else is a real error.
        if (!isUniqueViolation(e)) throw e;
      }
    }
    throw new ConflictException("could not allocate an auth_id");
  }

  /** Resolve Basic credentials; `null` on any failure (same generic 401). */
  async verifyCredentials(
    authId: string,
    token: string,
  ): Promise<Account | null> {
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.authId, authId))
      .limit(1);
    const ok = verifyTokenHash(
      token,
      account?.authTokenHash ?? DUMMY_TOKEN_HASH,
    );
    if (!account || !ok || account.status !== "active") return null;
    return account;
  }

  async getEntity(id: string): Promise<Account> {
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, id))
      .limit(1);
    if (!account) throw new NotFoundException("account not found");
    return account;
  }

  async get(id: string): Promise<PublicAccount> {
    return publicView(await this.getEntity(id));
  }

  async update(id: string, dto: UpdateAccountDto): Promise<PublicAccount> {
    const patch: Partial<Account> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.email !== undefined) patch.email = normalizeEmail(dto.email);

    try {
      const [updated] = await this.db
        .update(accounts)
        .set(patch)
        .where(eq(accounts.id, id))
        .returning();
      if (!updated) throw new NotFoundException("account not found");
      return publicView(updated);
    } catch (e) {
      if (constraintName(e) === "accounts_email_key")
        throw new ConflictException("email already exists");
      throw e;
    }
  }

  /** Rotate the single auth token; the previous token is invalid immediately. */
  async rotateToken(id: string): Promise<string> {
    const authToken = generateAuthToken();
    const [updated] = await this.db
      .update(accounts)
      .set({ authTokenHash: hashToken(authToken), updatedAt: new Date() })
      .where(eq(accounts.id, id))
      .returning({ id: accounts.id });
    if (!updated) throw new NotFoundException("account not found");
    return authToken;
  }

  /** Rotate the callback signing secret; affects future callbacks only. */
  async rotateCallbackSecret(id: string): Promise<string> {
    const callbackSecret = generateCallbackSecret();
    const [updated] = await this.db
      .update(accounts)
      .set({
        callbackSecretEnc: encryptSecret(callbackSecret, this.key),
        updatedAt: new Date(),
      })
      .where(eq(accounts.id, id))
      .returning({ id: accounts.id });
    if (!updated) throw new NotFoundException("account not found");
    return callbackSecret;
  }

  /** Decrypt the account's callback signing secret. Never returned to clients. */
  async callbackSecret(accountId: string): Promise<string> {
    const [account] = await this.db
      .select({ callbackSecretEnc: accounts.callbackSecretEnc })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!account) throw new NotFoundException("account not found");
    return decryptSecret(account.callbackSecretEnc, this.key);
  }

  /** Soft close: reject credentials and disable the account's gateways. */
  async close(id: string): Promise<PublicAccount> {
    const [updated] = await this.db.transaction(async (tx) => {
      const [account] = await tx
        .update(accounts)
        .set({ status: "closed", updatedAt: new Date() })
        .where(eq(accounts.id, id))
        .returning();
      if (!account) return [];
      await tx
        .update(gateways)
        .set({ enabled: false, updatedAt: new Date() })
        .where(eq(gateways.accountId, id));
      return [account];
    });
    if (!updated) throw new NotFoundException("account not found");
    return publicView(updated);
  }

  /** Best-effort `last_used_at`, at most once per account every five minutes. */
  async touchLastUsed(id: string): Promise<void> {
    const now = Date.now();
    const last = this.lastUsedAt.get(id) ?? 0;
    if (now - last < LAST_USED_THROTTLE_MS) return;
    this.lastUsedAt.set(id, now);
    try {
      await this.db
        .update(accounts)
        .set({ lastUsedAt: new Date(now) })
        .where(eq(accounts.id, id));
    } catch {
      // Best-effort: a failed touch must never fail an authenticated request.
    }
  }
}
