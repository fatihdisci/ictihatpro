import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { kvEnabled, kvGetJson, kvSetJson } from "../lib/kv";

vi.mock("../lib/kv", () => ({ kvEnabled: vi.fn(), kvGetJson: vi.fn(), kvSetJson: vi.fn() }));

let directory: string;
let cache: typeof import("../lib/cache");
const document = { text: "Madde metni", mimeType: "text/html" };
const day = 86_400_000;

beforeEach(async () => {
  vi.resetModules();
  vi.mocked(kvEnabled).mockReturnValue(false);
  vi.mocked(kvGetJson).mockReset();
  vi.mocked(kvSetJson).mockReset();
  directory = await fs.mkdtemp(path.join(tmpdir(), "ictihat-cache-test-"));
  vi.stubEnv("CACHE_DIR", directory);
  cache = await import("../lib/cache");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await fs.rm(directory, { recursive: true, force: true });
});

describe("belge önbelleği", () => {
  it("disk ve bellek arasında metni korur, atomik yazmadan geçici dosya bırakmaz", async () => {
    await cache.writeArticleCache("1234", document);
    expect(await cache.readArticleCache("1234")).toEqual(document);
    vi.resetModules();
    const cold = await import("../lib/cache");
    expect(await cold.readArticleCache("1234")).toEqual(document);
    expect((await fs.readdir(directory)).every((file) => file.endsWith(".json"))).toBe(true);
  });

  it("KV'den okuma kaydın yaşını sıfırlamaz", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
    vi.mocked(kvEnabled).mockReturnValue(true);
    vi.mocked(kvGetJson).mockResolvedValue({ cachedAt: Date.now() - day + 1000, value: document });
    expect(await cache.readArticleCache("1234")).toEqual(document);
    vi.advanceTimersByTime(1001);
    expect(await cache.readArticleCache("1234")).toBeNull();
  });

  it("KV yazımında özgün zaman damgasını saklar", async () => {
    vi.mocked(kvEnabled).mockReturnValue(true);
    await cache.writeArticleCache("1234", document);
    expect(kvSetJson).toHaveBeenCalledWith("article:1234", { cachedAt: expect.any(Number), value: document }, day / 1000);
  });

  it.each([null, {}, { value: null, cachedAt: 1 }, document, { cachedAt: Number.MAX_SAFE_INTEGER, value: document }])("bozuk/eski kayıt biçimini güvenli şekilde atlar: %j", async (value) => {
    const filename = createHash("sha256").update("article:1234").digest("hex") + ".json";
    await fs.writeFile(path.join(directory, filename), JSON.stringify(value));
    expect(await cache.readArticleCache("1234")).toBeNull();
  });

  it("boş metni önbelleğe almaz", async () => {
    await cache.writeArticleCache("1234", { text: " ", mimeType: "text/html" });
    expect(await cache.readArticleCache("1234")).toBeNull();
  });
});
