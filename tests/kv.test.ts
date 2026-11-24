import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kvIncrementWindow, kvSetJson } from "../lib/kv";

beforeEach(() => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://kv.example.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test");
});

describe("paylaşılan belge önbelleği", () => {
  it.each(["ğ".repeat(460_000), '"'.repeat(230_000)])(
    "UTF-8 ve JSON kaçışları dahil sınırı aşan gövdeyi Redis'e göndermez",
    async (text) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await kvSetJson("decision:1", { text }, 60);
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it("sınıra sığan belgeyi ve TTL değerini Redis'e gönderir", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json([{ result: "OK" }]));
    vi.stubGlobal("fetch", fetch);
    await kvSetJson("decision:1", { text: "Çekişmeli boşanma" }, 60);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual([
      ["SET", "decision:1", '{"text":"Çekişmeli boşanma"}', "EX", 60],
    ]);
  });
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
