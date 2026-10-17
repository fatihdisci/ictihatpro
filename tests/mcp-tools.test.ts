import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../lib/mcp";
import { issueSourceToken } from "../lib/source-token";
import { getLegislationDocument, getArticleTree, getArticleDocument, getGerekceDocument } from "../lib/mevzuat";
import { readDecisionCache, readLegislationCache, writeLegislationCache } from "../lib/cache";
import { getDecisionDocument } from "../lib/bedesten";
import { researchAndAnswer } from "../lib/research";
import { BedestenRateLimitError } from "../lib/bedesten-http";

vi.mock("../lib/mevzuat", async (original) => ({
  ...(await original<typeof import("../lib/mevzuat")>()),
  getLegislationDocument: vi.fn(), getArticleTree: vi.fn(), getArticleDocument: vi.fn(), getGerekceDocument: vi.fn(),
}));
vi.mock("../lib/bedesten", async (original) => ({
  ...(await original<typeof import("../lib/bedesten")>()), getDecisionDocument: vi.fn(),
}));
vi.mock("../lib/cache", () => ({
  readDecisionCache: vi.fn(), writeDecisionCache: vi.fn(),
  readLegislationCache: vi.fn(), writeLegislationCache: vi.fn(),
  readArticleCache: vi.fn(), writeArticleCache: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../lib/research", () => ({ researchAndAnswer: vi.fn() }));

const law = {
  legislationId: "4721", number: "4721", name: "Türk Medeni Kanunu", type: "Kanun",
  series: null, officialGazetteDate: null, officialGazetteNumber: null, url: null,
};
const decision = {
  documentId: "12345", court: "Yargıtay", chamber: "2. Hukuk Dairesi", esasNo: "2023/1234",
  kararNo: "2024/5678", date: null, finalization: null,
};
let server: ReturnType<typeof createMcpServer>;
let client: Client;
type Result = { isError?: boolean; structuredContent?: Record<string, unknown> };
async function call(name: string, args: Record<string, unknown>): Promise<Result> {
  return await client.callTool({ name, arguments: args }) as Result;
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("SESSION_SECRET", "mcp-test-secret-longer-than-thirty-two-characters");
  vi.mocked(readDecisionCache).mockResolvedValue(null);
  vi.mocked(readLegislationCache).mockResolvedValue(null);
  vi.mocked(writeLegislationCache).mockResolvedValue(undefined);
  server = createMcpServer();
  client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
});
afterEach(async () => {
  await client.close();
  await server.close();
  vi.unstubAllEnvs();
});

describe("MCP araçlarının protokol davranışı", () => {
  it("sahte belirteçte belge indirmez", async () => {
    const response = await call("ictihat_getir", { sourceToken: "invalid-token-xxxxxxxxxxxxx" });
    expect(response.isError).toBe(true);
    expect(getDecisionDocument).not.toHaveBeenCalled();
  });

  it("imzalı fakat yanlış künyeli metni doğrulamaz", async () => {
    vi.mocked(readDecisionCache).mockResolvedValue({ text: "2023 yılı 1234 dosya 2024 yılı 5678 kayıt. ".repeat(20), mimeType: "text/html" });
    const response = await call("ictihat_getir", { sourceToken: issueSourceToken("decision", decision) });
    expect(response.isError).toBe(true);
    expect(response.structuredContent?.error).toBe("tool_error");
  });

  it("bütün mevzuat sayfaları aynı önbellekten eksiksiz okunur", async () => {
    const text = "Madde içeriği. ".repeat(5000);
    vi.mocked(readLegislationCache).mockResolvedValue({ text, mimeType: "text/html" });
    const sourceToken = issueSourceToken("legislation", law);
    let joined = "";
    let page: number | null = 1;
    while (page !== null) {
      const response = await call("mevzuat_getir", { sourceToken, sayfa: page });
      expect(response.isError).toBeFalsy();
      joined += response.structuredContent?.text;
      page = response.structuredContent?.nextPage as number | null;
    }
    expect(joined).toBe(text);
    expect(getLegislationDocument).not.toHaveBeenCalled();
  });

  it("önbellekte olmayan mevzuatı bir kez indirip saklar", async () => {
    const document = { text: "Madde metni", mimeType: "text/html" };
    vi.mocked(getLegislationDocument).mockResolvedValue(document);
    const response = await call("mevzuat_getir", { sourceToken: issueSourceToken("legislation", law) });
    expect(response.isError).toBeFalsy();
    expect(writeLegislationCache).toHaveBeenCalledWith(law.legislationId, document);
  });

  it("olmayan belge sayfasında son sayfayı tekrarlamaz", async () => {
    vi.mocked(readLegislationCache).mockResolvedValue({ text: "Kısa metin", mimeType: "text/html" });
    const response = await call("mevzuat_getir", { sourceToken: issueSourceToken("legislation", law), sayfa: 2 });
    expect(response.isError).toBe(true);
    expect(response.structuredContent?.message).toContain("1 sayfa");
  });

  it("olmayan madde listesi sayfasını reddeder", async () => {
    vi.mocked(getArticleTree).mockResolvedValue([]);
    const response = await call("mevzuat_madde_listesi", { sourceToken: issueSourceToken("legislation", law), sayfa: 2 });
    expect(response.isError).toBe(true);
  });

  it("madde belirteci zincirini ve gerekçe hatasındaki kısmi başarıyı korur", async () => {
    vi.mocked(getArticleTree).mockResolvedValue([{ articleId: "m166", articleNo: 166, title: "Boşanma", path: ["Aile Hukuku"], gerekceId: "g166", updatedAt: null }]);
    vi.mocked(getArticleDocument).mockResolvedValue({ text: "Madde 166 metni", mimeType: "text/html" });
    vi.mocked(getGerekceDocument).mockRejectedValue(new Error("Servis kapalı"));
    const list = await call("mevzuat_madde_listesi", { sourceToken: issueSourceToken("legislation", law), madde_no: 166 });
    const articles = list.structuredContent?.articles as Array<{ articleToken: string }>;
    const response = await call("mevzuat_madde_getir", { articleToken: articles[0].articleToken, gerekce: true });
    expect(response.isError).toBeFalsy();
    expect(response.structuredContent).toMatchObject({ text: "Madde 166 metni", evidenceComplete: true, gerekce: null, gerekceNote: expect.stringContaining("getirilemedi") });
  });

  it("Bedesten kotası için makinece okunabilir bekleme süresi verir", async () => {
    vi.mocked(getLegislationDocument).mockRejectedValue(new BedestenRateLimitError(12));
    const response = await call("mevzuat_getir", { sourceToken: issueSourceToken("legislation", law) });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({ error: "rate_limit_exceeded", statusCode: 429, retryAfterSeconds: 12 });
  });

  it("boş semantik sonucu doğrulanmış başarı olarak işaretlemez, uyarıları korur", async () => {
    vi.mocked(researchAndAnswer).mockImplementation(async (_q, progress) => {
      progress({ type: "warning", message: "Kaynak taraması eksik kaldı" });
      return { title: "Kaynak yok", summary: "", summarySourceIds: [], sections: [], sources: [], limitations: ["Yeniden deneyin"] };
    });
    const response = await call("ictihat_semantik_ara", { soru: "Kira tespit davası" });
    expect(response.structuredContent).toMatchObject({ verified: false, partial: true, warnings: ["Kaynak taraması eksik kaldı", "Yeniden deneyin"] });
    expect(vi.mocked(researchAndAnswer).mock.calls[0][2]).toBeInstanceOf(AbortSignal);
  });
});
