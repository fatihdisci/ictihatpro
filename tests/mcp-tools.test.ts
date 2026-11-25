import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../lib/mcp";
import { issueSourceToken, verifySourceToken } from "../lib/source-token";
import { getLegislationDocument, getArticleTree, getArticleDocument, getGerekceDocument } from "../lib/mevzuat";
import { readDecisionCache, readLegislationCache, writeLegislationCache } from "../lib/cache";
import { getDecisionDocument } from "../lib/bedesten";
import { lookupDecision } from "../lib/decision-lookup";
import { PAGE_CHARS } from "../lib/evidence";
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
vi.mock("../lib/decision-lookup", () => ({ lookupDecision: vi.fn() }));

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

function expectedDocumentIntegrity(text: string) {
  const bytes = Buffer.from(text, "utf8");
  return { documentSha256: createHash("sha256").update(bytes).digest("hex"), documentBytes: bytes.length };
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

  it("künyeden doğrulanmış karar metnini parçaları eksilmeden sıra ile döndürür", async () => {
    const paragraph = "Karar gerekçesi 🏛️.\r\n";
    const text = "Esas: 2023/1234. Karar: 2024/5678.\n" + paragraph.repeat(Math.ceil(PAGE_CHARS * 2.5 / paragraph.length));
    const document = { text, mimeType: "text/html" };
    vi.mocked(lookupDecision).mockResolvedValue({ status: "found", decision, document });
    vi.mocked(readDecisionCache).mockResolvedValue(document);
    const integrity = expectedDocumentIntegrity(text);

    const response = await call("ictihat_kunye_ile_getir", { kunye: "Yargıtay 2. HD, E. 2023/1234, K. 2024/5678" });
    expect(response.isError).toBeFalsy();
    expect(response.structuredContent).toMatchObject({
      status: "found", verified: true, evidenceComplete: false, page: 1, nextPage: 2,
      metadata: { bedestenDocumentId: decision.documentId, esasNo: decision.esasNo, kararNo: decision.kararNo },
      sourceUrl: `https://mevzuat.adalet.gov.tr/ictihat/${decision.documentId}`,
      ...integrity,
    });
    const { sourceToken } = response.structuredContent!;
    expect(verifySourceToken(sourceToken as string, "decision")).toMatchObject({
      pagination: { pageChars: PAGE_CHARS, digest: integrity.documentSha256 },
    });
    let joined = response.structuredContent!.text as string;
    const totalPages = response.structuredContent!.totalPages as number;
    for (let page = 2; page <= totalPages; page += 1) {
      const next = await call("ictihat_getir", { sourceToken, sayfa: page });
      expect(next.isError).toBeFalsy();
      expect(next.structuredContent).toMatchObject({
        verified: true, page, totalPages, nextPage: page < totalPages ? page + 1 : null,
        metadata: response.structuredContent?.metadata,
        sourceUrl: response.structuredContent?.sourceUrl,
        ...integrity,
      });
      joined += next.structuredContent?.text;
    }
    expect(joined).toBe(text);
    expect(lookupDecision).toHaveBeenCalledTimes(1);
    expect(getDecisionDocument).not.toHaveBeenCalled();

    vi.mocked(readDecisionCache).mockResolvedValue({ ...document, text: text + "Değişiklik" });
    const changed = await call("ictihat_getir", { sourceToken, sayfa: 2 });
    expect(changed.isError).toBe(true);
    expect(changed.structuredContent?.message).toContain("Karar metni değişti");
    expect(changed.structuredContent).not.toHaveProperty("documentSha256");
  });

  it("tek sayfalık tam karar metnini devam belirteci olmadan döndürür", async () => {
    const document = { text: "Gerekçeli karar 👩‍⚖️ metni.\n".repeat(25), mimeType: "text/html" };
    vi.mocked(lookupDecision).mockResolvedValue({ status: "found", decision, document });
    const response = await call("ictihat_kunye_ile_getir", { kunye: "E. 2023/1234, K. 2024/5678" });
    expect(response.structuredContent).toMatchObject({
      status: "found", verified: true, evidenceComplete: true, text: document.text, nextPage: null, sourceToken: null,
      ...expectedDocumentIntegrity(document.text),
    });
  });

  it("birden fazla künye eşleştiğinde adayları belge metni ve erişim belirteci olmadan döndürür", async () => {
    const other = { ...decision, documentId: "98765", chamber: "4. Hukuk Dairesi" };
    vi.mocked(lookupDecision).mockResolvedValue({ status: "ambiguous", candidates: [decision, other] });
    const response = await call("ictihat_kunye_ile_getir", { kunye: "E. 2023/1234, K. 2024/5678" });
    expect(response.isError).toBeFalsy();
    expect(response.structuredContent).toMatchObject({
      status: "ambiguous", verified: false, candidates: [{ bedestenDocumentId: "12345" }, { bedestenDocumentId: "98765" }],
    });
    expect(response.structuredContent).not.toHaveProperty("text");
    expect(JSON.stringify(response.structuredContent)).not.toContain("sourceToken");
  });

  it("doğrulanamayan belgeyi kayıt bulunamamasından ayırır", async () => {
    const kunye = "E. 2023/1234, K. 2024/5678";
    vi.mocked(lookupDecision).mockResolvedValueOnce({ status: "not_found" });
    const missing = await call("ictihat_kunye_ile_getir", { kunye });
    expect(missing.structuredContent).toMatchObject({ status: "not_found", verified: false });

    vi.mocked(lookupDecision).mockResolvedValueOnce({ status: "unverified", decision, message: "Karar numarası metinde doğrulanamadı" });
    const unverified = await call("ictihat_kunye_ile_getir", { kunye });
    expect(unverified.structuredContent).toMatchObject({ status: "unverified", verified: false, metadata: { bedestenDocumentId: "12345" } });
    expect(unverified.structuredContent).not.toHaveProperty("text");
    expect(unverified.structuredContent).not.toHaveProperty("sourceToken");
  });

  it("geçersiz künye ve Bedesten kotası için birbirinden farklı hata kodları verir", async () => {
    vi.mocked(lookupDecision).mockResolvedValueOnce({ status: "invalid", message: "Esas ve karar numaralarını yazın." });
    const invalid = await call("ictihat_kunye_ile_getir", { kunye: "2023/1234" });
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent).toMatchObject({ status: "invalid", error: "invalid_citation", verified: false });

    vi.mocked(lookupDecision).mockRejectedValueOnce(new BedestenRateLimitError(12));
    const throttled = await call("ictihat_kunye_ile_getir", { kunye: "E. 2023/1234, K. 2024/5678" });
    expect(throttled.isError).toBe(true);
    expect(throttled.structuredContent).toMatchObject({ error: "rate_limit_exceeded", statusCode: 429, retryAfterSeconds: 12 });
  });

  it("mevzuat sayfalarını ilk yanıtta alınan metin sürümüne bağlar", async () => {
    const text = "Madde içeriği. § 📑\n".repeat(5000);
    const document = { text, mimeType: "text/html" };
    vi.mocked(readLegislationCache).mockResolvedValue(document);
    let sourceToken = issueSourceToken("legislation", law);
    let continuationToken = "";
    let joined = "";
    let page: number | null = 1;
    const integrity = expectedDocumentIntegrity(text);
    while (page !== null) {
      const response = await call("mevzuat_getir", { sourceToken, sayfa: page });
      expect(response.isError).toBeFalsy();
      expect(response.structuredContent).toMatchObject({
        ...integrity, page, metadata: { bedestenLegislationId: law.legislationId },
      });
      joined += response.structuredContent?.text;
      page = response.structuredContent?.nextPage as number | null;
      if (page !== null) {
        sourceToken = response.structuredContent?.sourceToken as string;
        expect(sourceToken).toBeTruthy();
        if (continuationToken) expect(sourceToken).toBe(continuationToken);
        continuationToken = sourceToken;
      }
    }
    expect(joined).toBe(text);
    expect(getLegislationDocument).not.toHaveBeenCalled();

    vi.mocked(readLegislationCache).mockResolvedValue({ ...document, text: "Değişiklik " + text });
    const changed = await call("mevzuat_getir", { sourceToken: continuationToken, sayfa: 2 });
    expect(changed.isError).toBe(true);
    expect(changed.structuredContent?.message).toContain("Mevzuat metni değişti");
    expect(changed.structuredContent).not.toHaveProperty("text");
  });

  it.each(["decision", "legislation"] as const)("%s kesiti tüm belgenin UTF-8 byte sayısını ve özetini taşır", async (kind) => {
    const text = "Esas: 2023/1234. Karar: 2024/5678.\n" + "Dava gerekçesi 🏛️.\r\n".repeat(4000);
    const document = { text, mimeType: "text/html" };
    vi.mocked(readDecisionCache).mockResolvedValue(document);
    vi.mocked(readLegislationCache).mockResolvedValue(document);
    const name = kind === "decision" ? "ictihat_getir" : "mevzuat_getir";
    const summary = kind === "decision" ? decision : law;
    const response = await call(name, { sourceToken: issueSourceToken(kind, summary), odak: "dava" });
    const integrity = expectedDocumentIntegrity(text);
    expect(response.isError).toBeFalsy();
    expect(response.structuredContent).toMatchObject({
      ...integrity, mode: "excerpt", evidenceComplete: false, nextPage: 1,
    });
    expect(response.structuredContent?.text).not.toBe(text);
    expect(verifySourceToken(response.structuredContent?.sourceToken as string, kind)).toMatchObject({
      pagination: { pageChars: PAGE_CHARS, digest: integrity.documentSha256 },
    });
  });

  it("normal aramayla bulunan kararın devam sayfalarını da aynı metne bağlar", async () => {
    const document = { text: "Esas: 2023/1234. Karar: 2024/5678.\n" + "Karar gerekçesi.\n".repeat(PAGE_CHARS), mimeType: "text/html" };
    vi.mocked(readDecisionCache).mockResolvedValue(document);
    const searchToken = issueSourceToken("decision", decision);
    const first = await call("ictihat_getir", { sourceToken: searchToken, sayfa: 1 });
    const sourceToken = first.structuredContent?.sourceToken;
    expect(first.structuredContent?.nextPage).toBe(2);
    expect(typeof sourceToken).toBe("string");
    expect(sourceToken).not.toBe(searchToken);

    vi.mocked(readDecisionCache).mockResolvedValue({ ...document, text: document.text + "Değişiklik" });
    const changed = await call("ictihat_getir", { sourceToken, sayfa: 2 });
    expect(changed.isError).toBe(true);
    expect(changed.structuredContent?.message).toContain("Karar metni değişti");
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

  it("semantik sonuçtaki karar kesitini tam metin olarak işaretlemez", async () => {
    vi.mocked(researchAndAnswer).mockResolvedValue({
      title: "Karar", summary: "", summarySourceIds: [], sections: [], limitations: [],
      sources: [{
        ...decision, id: "K1", kind: "decision", sourceUrl: "https://mevzuat.adalet.gov.tr/ictihat/12345",
        excerpt: "Kararın seçilen bölümü", evidenceComplete: false,
      }],
    });
    const response = await call("ictihat_semantik_ara", { soru: "Kira tespit davası" });
    expect(response.structuredContent?.decisions).toMatchObject([{ excerpt: "Kararın seçilen bölümü", evidenceComplete: false }]);
    expect(response.structuredContent).not.toHaveProperty("fast");
    expect(vi.mocked(researchAndAnswer).mock.calls[0][4]).toBe("sources");
  });

  it("hızlı ön taramayı sunumda belirtir, seçilen filtreyi ve belge belirtecini korur", async () => {
    const soru = "Kira tespit davası";
    const kaynaklar = ["ISTINAF"];
    vi.mocked(researchAndAnswer).mockResolvedValue({
      title: "Karar", summary: "", summarySourceIds: [], sections: [], limitations: [], searchedSources: ["ISTINAF"],
      sources: [{
        ...decision, id: "K1", kind: "decision", sourceUrl: "https://mevzuat.adalet.gov.tr/ictihat/12345",
        excerpt: "Seçilen pasaj", evidenceComplete: false,
      }],
    });
    const response = await call("ictihat_semantik_ara", { soru, kaynaklar, hizli: true });
    expect(vi.mocked(researchAndAnswer)).toHaveBeenCalledWith(soru, expect.any(Function), expect.any(AbortSignal), kaynaklar, "sources-fast");
    expect(response.structuredContent).toMatchObject({
      fast: true, partial: false, warnings: [], searchedSources: kaynaklar,
      presentation: { rules: expect.arrayContaining([expect.stringContaining("ön tarama")]) },
      decisions: [{ excerpt: "Seçilen pasaj", evidenceComplete: false, sourceToken: expect.any(String) }],
    });
    const returned = response.structuredContent?.decisions as Array<{ sourceToken: string }>;
    expect(verifySourceToken(returned[0].sourceToken, "decision")).toEqual(decision);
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
