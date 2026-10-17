import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kvIncrementWindow } from "../lib/kv";

beforeEach(() => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://kv.example.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("paylaşılan kota sayacı", () => {
  it.each([null, 0, -1, "", 1.5, "NaN"])("geçersiz sayaç sonucunu sıfır kota olarak kabul etmez: %s", async (count) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([{ result: count }, { result: 1 }])));
    expect(await kvIncrementWindow("test", 60)).toBeNull();
  });

  it("geçerli sayaç sonucunu döndürür", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([{ result: 5 }, { result: 1 }])));
    expect(await kvIncrementWindow("test", 60)).toBe(5);
  });
});
