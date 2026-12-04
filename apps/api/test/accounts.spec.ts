import type { ExecutionContext } from "@nestjs/common";
import { AccountAuthGuard } from "../src/common/guards/account-auth.guard.js";
import {
  DUMMY_TOKEN_HASH,
  generateAuthId,
  generateAuthToken,
  hashToken,
  verifyTokenHash,
} from "../src/modules/accounts/account-credentials.js";

const basic = (value: string) =>
  `Basic ${Buffer.from(value).toString("base64")}`;

function context(authorization?: string, isPublic = false) {
  const req: Record<string, unknown> = {
    headers: authorization ? { authorization } : {},
  };
  const res = { setHeader: vi.fn() };
  const reflector = {
    getAllAndOverride: vi.fn(() => isPublic),
  };
  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
  return { ctx, req, res, reflector };
}

function guardFor(
  verify: (authId: string, token: string) => Promise<unknown> = async () =>
    null,
) {
  const accounts = {
    verifyCredentials: vi.fn(verify),
    touchLastUsed: vi.fn(async () => undefined),
  };
  return {
    accounts,
    guard: new AccountAuthGuard(
      {
        getAllAndOverride: vi.fn(() => false),
      } as never,
      accounts as never,
    ),
  };
}

describe("account credentials", () => {
  it("generates URL-safe auth ids and tokens", () => {
    const id = generateAuthId();
    expect(id).toMatch(/^AC[0-9A-HJKMNP-TV-Z]{30}$/);
    expect(generateAuthToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("hashes tokens and verifies in constant time without storing plaintext", () => {
    const token = generateAuthToken();
    const hash = hashToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect(verifyTokenHash(token, hash)).toBe(true);
    expect(verifyTokenHash(`${token}x`, hash)).toBe(false);
    expect(verifyTokenHash(token, DUMMY_TOKEN_HASH)).toBe(false);
  });
});

describe("AccountAuthGuard", () => {
  it("allows public routes without credentials", async () => {
    const { ctx, reflector } = context(undefined, true);
    const accounts = {
      verifyCredentials: vi.fn(),
      touchLastUsed: vi.fn(),
    };
    const guard = new AccountAuthGuard(reflector as never, accounts as never);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(accounts.verifyCredentials).not.toHaveBeenCalled();
  });

  it("rejects without a Basic header and sets the challenge", async () => {
    const { ctx, res } = context();
    const { guard } = guardFor();
    await expect(guard.canActivate(ctx)).rejects.toThrow("invalid credentials");
    expect(res.setHeader).toHaveBeenCalledWith(
      "WWW-Authenticate",
      'Basic realm="gsm2sip"',
    );
  });

  it("rejects non-Basic schemes and malformed credentials", async () => {
    for (const value of [
      "Bearer abc",
      basic("no-colon"),
      basic(":token"),
      basic("authId:"),
    ]) {
      const { ctx } = context(value);
      const { guard } = guardFor();
      await expect(guard.canActivate(ctx)).rejects.toThrow(
        "invalid credentials",
      );
    }
  });

  it("rejects unknown accounts and bad tokens with the same error", async () => {
    const { ctx } = context(basic("ACUNKNOWN:token"));
    const { guard, accounts } = guardFor(async () => null);
    await expect(guard.canActivate(ctx)).rejects.toThrow("invalid credentials");
    expect(accounts.verifyCredentials).toHaveBeenCalledWith(
      "ACUNKNOWN",
      "token",
    );
    expect(accounts.touchLastUsed).not.toHaveBeenCalled();
  });

  it("attaches the account and records last use on success", async () => {
    const { ctx, req } = context(basic("ACOK:secret-token"));
    const account = { id: "uuid-1", authId: "ACOK", name: "Acme" };
    const { guard, accounts } = guardFor(async () => account);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.account).toEqual(account);
    expect(req.accountId).toBe("uuid-1");
    expect(accounts.touchLastUsed).toHaveBeenCalledWith("uuid-1");
  });
});
