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
