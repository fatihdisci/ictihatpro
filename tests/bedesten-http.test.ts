import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const endpoint = {
  base: "https://bedesten.example.invalid",
  path: "/decision",
  payload: { documentId: "12345" },
  errorPrefix: "Bedesten",
};

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("KV_REST_API_URL", "");
  vi.stubEnv("BEDESTEN_RATE_MAX_WAIT_S", "0");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Bedesten kota beklemesi", () => {
  it.each(["120", "Tue, 22 Sep 2026 12:02:00 GMT"])(
    "iki dakikalık Retry-After süresini korur (%s)",
    async (retryAfter) => {
      vi.setSystemTime(new Date("2026-09-22T12:00:00Z"));
      const fetch = vi.fn().mockResolvedValueOnce(new Response(null, {
        status: 429, headers: { "Retry-After": retryAfter },
      })).mockResolvedValueOnce(Response.json({ data: { available: true } }));
      vi.stubGlobal("fetch", fetch);
      const { postBedesten } = await import("../lib/bedesten-http");

      await expect(postBedesten(endpoint)).rejects.toMatchObject({ retryAfterSeconds: 121 });
      vi.advanceTimersByTime(61_000);
      await expect(postBedesten(endpoint)).rejects.toMatchObject({ retryAfterSeconds: 60 });
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      await expect(postBedesten(endpoint)).resolves.toEqual({ available: true });
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  );
});

describe("Bedesten geçici bağlantı hataları", () => {
  const reset = () => new TypeError("fetch failed", {
    cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
  });

  beforeEach(() => {
    vi.stubEnv("BEDESTEN_RATE_CAPACITY", "5");
  });

  it("kopan bağlantıyı yeniden dener ve veriyi döndürür", async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(reset())
      .mockResolvedValueOnce(Response.json({ data: { ok: true } }));
    vi.stubGlobal("fetch", fetch);
    const { postBedesten } = await import("../lib/bedesten-http");

    const pending = postBedesten(endpoint);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("geçici 503 yanıtını yeniden dener", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: { ok: true } }));
    vi.stubGlobal("fetch", fetch);
    const { postBedesten } = await import("../lib/bedesten-http");

    const pending = postBedesten(endpoint);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("süren kopmada nedeni belirten hata verir", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.reject(reset()));
    vi.stubGlobal("fetch", fetch);
    const { postBedesten, BedestenUnavailableError } = await import("../lib/bedesten-http");

    const pending = postBedesten(endpoint).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await pending;
    expect(error).toBeInstanceOf(BedestenUnavailableError);
    expect((error as Error).message).toBe("Bedesten servisine bağlanılamadı (ECONNRESET). Kısa süre sonra yeniden deneyin.");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("zaman aşımını yeniden denemez", async () => {
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    const fetch = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal("fetch", fetch);
    const { postBedesten } = await import("../lib/bedesten-http");

    await expect(postBedesten(endpoint)).rejects.toThrow("Bedesten 30 saniye içinde yanıt vermedi.");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
