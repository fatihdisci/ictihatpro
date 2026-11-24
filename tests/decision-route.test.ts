import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/decision/route";
import { isAuthorized } from "../lib/auth";
import { lookupDecision, readVerifiedDecisionDocument } from "../lib/decision-lookup";
import { BedestenRateLimitError } from "../lib/bedesten-http";

vi.mock("../lib/auth", () => ({
  assertTrustedOrigin: vi.fn().mockResolvedValue(true),
  isAuthorized: vi.fn(),
  clientAddress: () => "127.0.0.1",
}));
vi.mock("../lib/decision-lookup");
vi.mock("../lib/rate-limit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
}));

const url = "http://localhost/api/decision";
const citation = "Yargıtay 3. HD E. 2023/123 K. 2024/456";
function post(body: string) {
  return POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }));
}

beforeEach(() => {
  vi.mocked(isAuthorized).mockReset().mockResolvedValue(true);
  vi.mocked(lookupDecision).mockReset();
});

describe("web künye sorgusu", () => {
  it("oturum yoksa arama ve metin indirme başlamaz", async () => {
    vi.mocked(isAuthorized).mockResolvedValue(false);
    expect((await post(JSON.stringify({ citation }))).status).toBe(401);
    expect((await GET(new Request(url + "?id=10000"))).status).toBe(401);
    expect(lookupDecision).not.toHaveBeenCalled();
  });

  it("kaynak kartının künyesi doğrulanamazsa belge metnini döndürmez", async () => {
    vi.mocked(readVerifiedDecisionDocument).mockResolvedValueOnce({
      status: "unverified", message: "Karar numarası doğrulanamadı.",
    });
    const query = new URLSearchParams({ id: "10000", esasNo: "2023/123", kararNo: "2024/456" });
    const response = await GET(new Request(url + "?" + query));
    expect(response.status).toBe(422);
    expect(await response.json()).not.toHaveProperty("text");
    expect((await GET(new Request(url + "?id=10000&esasNo=2023/123"))).status).toBe(400);
  });

  it("bozuk ve büyük istekleri Bedesten'e gitmeden reddeder", async () => {
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify({ citation: " " }))).status).toBe(400);
    expect((await post(JSON.stringify({ citation: "x".repeat(1001) }))).status).toBe(400);
    expect((await post("x".repeat(8193))).status).toBe(413);
    expect(lookupDecision).not.toHaveBeenCalled();
  });

  it("tekil kararda uzun metnin sonunu ve resmî kimliği korur", async () => {
    const result = {
      status: "found" as const,
      decision: { documentId: "10000", court: "Yargıtay", chamber: "3. Hukuk Dairesi",
        esasNo: "2023/123", kararNo: "2024/456", date: null, finalization: null },
      document: { mimeType: "text/plain", text: "Kararın gerekçesi. ".repeat(5000) + "HÜKÜM" },
    };
    vi.mocked(lookupDecision).mockResolvedValue(result);
    const response = await post(JSON.stringify({ citation }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(lookupDecision).toHaveBeenCalledWith(citation);
  });

  it("sonuçsuz arama, belirsizlik ve geçici kota hatası ayrı yanıtlar üretir", async () => {
    vi.mocked(lookupDecision)
      .mockResolvedValueOnce({ status: "not_found" })
      .mockResolvedValueOnce({ status: "ambiguous", candidates: [] })
      .mockRejectedValueOnce(new BedestenRateLimitError(14));
    expect((await post(JSON.stringify({ citation }))).status).toBe(404);
    expect((await post(JSON.stringify({ citation }))).status).toBe(409);
    const limited = await post(JSON.stringify({ citation }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("14");
  });
});
