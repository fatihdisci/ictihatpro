import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueSourceToken, verifySourceToken } from "../lib/source-token";

const originalSecret = process.env.SESSION_SECRET;

describe("MCP kaynak belirteci", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-that-is-longer-than-thirty-two-characters";
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalSecret == null) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSecret;
  });

  it("imzalı veriyi aynı tür için doğrular", () => {
    const token = issueSourceToken("decision", { documentId: "1234" });
    expect(verifySourceToken(token, "decision")).toEqual({ documentId: "1234" });
  });

  it("değiştirilmiş veya başka türdeki belirteci reddeder", () => {
    const token = issueSourceToken("decision", { documentId: "1234" });
    expect(() => verifySourceToken(`${token}x`, "decision")).toThrow("doğrulanamadı");
    expect(() => verifySourceToken(token, "legislation")).toThrow("türü geçersiz");
  });

  it("tam sona erme anında belirteci reddeder", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const token = issueSourceToken("decision", { documentId: "1234" }, 60);
    vi.advanceTimersByTime(60_000);
    expect(() => verifySourceToken(token, "decision")).toThrow("süresi doldu");
  });

  it("imzaya eklenen base64 dışı karakterleri reddeder", () => {
    const token = issueSourceToken("decision", { documentId: "1234" });
    expect(() => verifySourceToken(token + "!", "decision")).toThrow("doğrulanamadı");
  });

  it("kendi doğrulayıcısının kabul edemeyeceği büyük belirteci üretmez", () => {
    expect(() => issueSourceToken("decision", { text: "x".repeat(6000) })).toThrow("çok uzun");
  });
});
