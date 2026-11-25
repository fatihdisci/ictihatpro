import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/health/route";
import { searchDecisions } from "../lib/bedesten";
import { getArticleTree, searchLegislation } from "../lib/mevzuat";
import { rateLimit } from "../lib/rate-limit";

vi.mock("../lib/bedesten", () => ({ searchDecisions: vi.fn() }));
vi.mock("../lib/mevzuat", () => ({ searchLegislation: vi.fn(), getArticleTree: vi.fn() }));
vi.mock("../lib/rate-limit", () => ({ rateLimit: vi.fn() }));

const secret = "test-cron-secret";

function request(authorization?: string) {
  return GET(new Request("https://ictihat.example/api/health", {
    headers: authorization === undefined ? undefined : { Authorization: authorization },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(rateLimit).mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sağlık kontrolü", () => {
  it.each([undefined, "", secret])("kimlik bilgisi yoksa yalnız sunucu durumunu gösterir (%s)", async (configured) => {
    vi.stubEnv("CRON_SECRET", configured);
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });
    expect(rateLimit).not.toHaveBeenCalled();
    expect(searchDecisions).not.toHaveBeenCalled();
    expect(searchLegislation).not.toHaveBeenCalled();
    expect(getArticleTree).not.toHaveBeenCalled();
  });

  it.each([undefined, "", secret])("hatalı kimlik bilgisini Bedesten'e gitmeden reddeder (%s)", async (configured) => {
    vi.stubEnv("CRON_SECRET", configured);
    const response = await request("Bearer invalid");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(rateLimit).not.toHaveBeenCalled();
    expect(searchDecisions).not.toHaveBeenCalled();
    expect(searchLegislation).not.toHaveBeenCalled();
  });

  it("zamanlanmış yetkili istekte karar ve mevzuat servislerini doğrular", async () => {
    vi.stubEnv("CRON_SECRET", secret);
    vi.mocked(searchDecisions).mockResolvedValue({ total: 1, decisions: [{
      documentId: "10000", court: "Yargıtay", chamber: null,
      esasNo: "2023/123", kararNo: "2024/456", date: "10.05.2024", finalization: null,
    }] });
    vi.mocked(searchLegislation).mockResolvedValue({ total: 1, documents: [{
      legislationId: "10001", number: "4721", name: "Türk Medeni Kanunu", type: "KANUN",
      series: null, officialGazetteDate: null, officialGazetteNumber: null, url: null,
    }] });
    vi.mocked(getArticleTree).mockResolvedValue(Array.from({ length: 500 }, (_, index) => ({
      articleId: String(index), articleNo: index + 1, title: null, path: [], gerekceId: null, updatedAt: null,
    })));

    const response = await request(`Bearer ${secret}`);
    expect(response.status).toBe(200);
    expect((await response.json()).checks.map((check: { ok: boolean }) => check.ok)).toEqual([true, true, true]);
    expect(getArticleTree).toHaveBeenCalledWith("10001");
    expect(rateLimit).toHaveBeenCalledWith("health:canary", 4, 3_600_000);
  });

  it("yetkili istek kotası dolunca sonraki deneme süresini bildirir", async () => {
    vi.stubEnv("CRON_SECRET", secret);
    vi.mocked(rateLimit).mockResolvedValue({ allowed: false, retryAfterSeconds: 29 });
    const response = await request(`Bearer ${secret}`);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("29");
    expect(searchDecisions).not.toHaveBeenCalled();
    expect(searchLegislation).not.toHaveBeenCalled();
  });

  it("Bedesten hatasını yetkili yanıtta sınırlı uzunlukla gösterir", async () => {
    vi.stubEnv("CRON_SECRET", secret);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(searchDecisions).mockRejectedValue(new Error("x".repeat(500)));
    vi.mocked(searchLegislation).mockResolvedValue({ total: 0, documents: [] });
    const response = await request(`Bearer ${secret}`);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, checks: [
      { name: "bedesten:karar-arama", ok: false, detail: "x".repeat(240) },
      { name: "bedesten:mevzuat-arama", ok: false },
    ] });
    expect(getArticleTree).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(expect.any(String), ["bedesten:karar-arama", "bedesten:mevzuat-arama"]);
  });
});
