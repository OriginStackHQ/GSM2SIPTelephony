import { urlShapeProblem } from "@gsm2sip-telephony/telephony-common";
import {
  assertSafeTargetUrl,
  isPrivateAddress,
} from "../src/safe-target.js";

const targetUrlProblem = (raw: string, allowInsecure = false) =>
  urlShapeProblem(raw, "media", { allowInsecure });

describe("target URL shape", () => {
  it("accepts wss and rejects insecure schemes by default", () => {
    expect(targetUrlProblem("wss://bot.example.com/ws")).toBeNull();
    expect(targetUrlProblem("ws://bot.example.com/ws")).toMatch(/wss/);
    expect(targetUrlProblem("https://bot.example.com/ws")).toMatch(/wss/);
  });

  it("allows ws in development mode", () => {
    expect(targetUrlProblem("ws://bot.example.com/ws", true)).toBeNull();
    expect(targetUrlProblem("http://bot.example.com/ws", true)).toMatch(/ws/);
  });

  it("rejects userinfo, fragments, control characters and long URLs", () => {
    expect(targetUrlProblem("wss://user:pass@bot.example.com/ws")).toMatch(
      /userinfo/,
    );
    expect(targetUrlProblem("wss://bot.example.com/ws#frag")).toMatch(
      /fragment/,
    );
    expect(targetUrlProblem("wss://bot.example.com/a b")).toMatch(/control/);
    expect(
      targetUrlProblem(`wss://bot.example.com/${"a".repeat(500)}`),
    ).toMatch(/too long/);
  });
});

describe("private address detection", () => {
  it("flags loopback, private, link-local and multicast ranges", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.1.1",
      "100.64.0.1",
      "224.0.0.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "ff02::1",
    ])
      expect(isPrivateAddress(ip)).toBe(true);
  });

  it("allows public addresses", () => {
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
    expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
  });

  it("flags IPv4-mapped IPv6 in dotted and hex forms", () => {
    for (const ip of [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
    ])
      expect(isPrivateAddress(ip)).toBe(true);
  });
});

describe("connect-time SSRF check", () => {
  it("accepts allowlisted hosts without DNS", async () => {
    await expect(
      assertSafeTargetUrl("wss://host.docker.internal/ws", [
        "host.docker.internal",
      ]),
    ).resolves.toBeUndefined();
  });

  it("rejects a private IP literal", async () => {
    await expect(assertSafeTargetUrl("wss://10.0.0.5/ws")).rejects.toThrow(
      /private host/,
    );
    await expect(assertSafeTargetUrl("wss://[::1]/ws")).rejects.toThrow(
      /private host/,
    );
  });

  it("accepts a public IP literal", async () => {
    await expect(
      assertSafeTargetUrl("wss://8.8.8.8/ws"),
    ).resolves.toBeUndefined();
    await expect(
      assertSafeTargetUrl("wss://[2001:4860:4860::8888]/ws"),
    ).resolves.toBeUndefined();
  });

  it("rejects a hostname that resolves to loopback", async () => {
    await expect(assertSafeTargetUrl("wss://localhost/ws")).rejects.toThrow(
      /private address/,
    );
  });
});
