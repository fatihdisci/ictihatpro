import { describe, expect, it } from "vitest";
import type { DecisionSummary } from "../lib/bedesten";
import { matchesDecisionCitation, parseDecisionCitation } from "../lib/decision-citation";

const yargitay: DecisionSummary = {
  documentId: "123456",
  court: "Yargıtay Kararı",
  chamber: "3. Hukuk Dairesi",
  esasNo: "2023/123",
  kararNo: "2024/456",
  date: "12.03.2024",
  finalization: null,
};

describe("Karar künyesi", () => {
  it.each([
    "T.C. Yargıtay 3. Hukuk Dairesi, E. 2023/123, K. 2024/456, T. 12.03.2024",
    "YARGITAY 3. HD, E2023/123K2024/456, 2024-03-12",
    "Yargıtay H3\nEsas No: 2023 / 00123\nKarar No: 2024 / 0456\nKarar Tarihi: 12/3/2024",
    "Yargıtay 3. H.D. · 2023/123 E. · 2024/456 K. · 12-03-2024 T.",
    "Yargıtay 3. Hukuk Dairesi, 12.03.2024 T., 2023/123 E., 2024/456 K.",
    "Yargıtay 3. HD, 2023/123 E. ve 2024/456 K., T: 12.03.2024",
    "Yarg. 3. HD, K2024/456E2023/123, 12/03/2024 tarihli",
    "Yargıtay 3. HD, E. No: 2023/123, K. No: 2024/456, 12.03.2024",
  ])("yaygın yazımları aynı künye olarak tanır: %s", (raw) => {
    expect(parseDecisionCitation(raw)).toMatchObject({
      citation: { court: "YARGITAY", chamber: "3. hukuk dairesi", esasNo: "2023/123", kararNo: "2024/456", date: "12.03.2024" },
    });
  });

  it("resmî bağlantıyı ayrı bir doğrulama koşulu olarak korur", () => {
    const parsed = parseDecisionCitation(
      "Yargıtay Kararı · 3. Hukuk Dairesi\n2023/123 E. · 2024/456 K. · 12.03.2024\nhttps://mevzuat.adalet.gov.tr/ictihat/123456"
    );
    if (!("citation" in parsed)) throw new Error(parsed.message);
    expect(parsed.citation.documentId).toBe("123456");
    expect(matchesDecisionCitation(parsed.citation, yargitay)).toBe(true);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, documentId: "999999" })).toBe(false);
  });

  it("esas numarasının kısa çizgiyle ayrılan kısımlarını korur", () => {
    const parsed = parseDecisionCitation("Yargıtay HGK, E. 2017/3-001332, K. 2021/284");
    expect(parsed).toMatchObject({ citation: { esasNo: "2017/3-1332", kararNo: "2021/284", chamber: "hukuk genel kurulu" } });
  });

  it("kısaltılan idari daire ve kurul adlarını tanır", () => {
    expect(parseDecisionCitation("Danıştay 10. D., 2023/123 E. 2024/456 K.")).toMatchObject({
      citation: { court: "DANISTAY", chamber: "10. daire" },
    });
    expect(parseDecisionCitation("İ.D.D.K., E. 2023/123, K. 2024/456")).toMatchObject({
      citation: { court: "DANISTAY", chamber: "idare dava daireleri kurulu" },
    });
    expect(parseDecisionCitation("Kanun Yararına Bozma, E. 2023/123, K. 2024/456")).toMatchObject({
      citation: { court: "KYB" },
    });
  });

  it.each([
    { court: "İstinaf Hukuk Mahkemesi Kararı", chamber: "Konya Bölge Adliye Mahkemesi 3. Hukuk Dairesi" },
    { court: "Kanun Yararına Bozma Kararları", chamber: "3. Hukuk Dairesi" },
    { court: "Danıştay Kararı", chamber: "8. Daire" },
  ])("Bedesten kaynak kartının koleksiyon ve daire künyesini tekrar arar: $court", ({ court, chamber }) => {
    const row = { ...yargitay, court, chamber };
    const parsed = parseDecisionCitation(`${court} · ${chamber}\n2023/123 E. · 2024/456 K. · 12.03.2024`);
    if (!("citation" in parsed)) throw new Error(parsed.message);
    expect(matchesDecisionCitation(parsed.citation, row)).toBe(true);
    expect(matchesDecisionCitation(parsed.citation, yargitay)).toBe(false);
  });

  it("BAM şehri ve dairesi ile aynı esas ve karar numaralı kayıtları ayırır", () => {
    const parsed = parseDecisionCitation("İstanbul Bölge Adliye Mahkemesi 39. Hukuk Dairesi, E. 2023/123 K. 2024/456");
    if (!("citation" in parsed)) throw new Error(parsed.message);
    expect(parsed.citation).toMatchObject({ court: "ISTINAF", chamber: "istanbul bam 39. hukuk dairesi" });
    const bam = { ...yargitay, court: "İstinaf Hukuk Kararı", chamber: "İstanbul BAM 39. Hukuk Dairesi" };
    expect(matchesDecisionCitation(parsed.citation, bam)).toBe(true);
    expect(matchesDecisionCitation(parsed.citation, { ...bam, chamber: "Ankara BAM 39. Hukuk Dairesi" })).toBe(false);
    expect(matchesDecisionCitation(parsed.citation, { ...bam, chamber: "İstanbul BAM 38. Hukuk Dairesi" })).toBe(false);
    expect(matchesDecisionCitation(parsed.citation, yargitay)).toBe(false);
    const city = parseDecisionCitation("İstanbul BAM E. 2023/123 K. 2024/456");
    if (!("citation" in city)) throw new Error(city.message);
    expect(matchesDecisionCitation(city.citation, bam)).toBe(true);
    expect(matchesDecisionCitation(city.citation, { ...bam, chamber: "Ankara BAM 39. Hukuk Dairesi" })).toBe(false);
  });

  it("eşleşme için girilen bütün alanları ve numara bölümlerini doğrular", () => {
    const parsed = parseDecisionCitation("Yargıtay 3. HD E. 2023/123 K. 2024/456 T. 12.03.2024");
    if (!("citation" in parsed)) throw new Error(parsed.message);
    expect(matchesDecisionCitation(parsed.citation, yargitay)).toBe(true);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, esasNo: "2023 / 00123" })).toBe(true);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, esasNo: "2023/123-9" })).toBe(false);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, kararNo: "2024/4560" })).toBe(false);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, date: null })).toBe(false);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, chamber: "3. Ceza Dairesi" })).toBe(false);
    expect(matchesDecisionCitation(parsed.citation, { ...yargitay, court: "Danıştay Kararı" })).toBe(false);
  });

  it.each([
    "Anayasa Mahkemesi E. 2023/123 K. 2024/456",
    "Yargıtay X Dairesi E. 2023/123 K. 2024/456",
    "Yargıtay 99. HD E. 2023/123 K. 2024/456",
    "Yargıtay Danıştay E. 2023/123 K. 2024/456",
    "Danıştay 3. Hukuk Dairesi E. 2023/123 K. 2024/456",
    "Bursa BAM 3. Ceza Dairesi E. 2023/123 K. 2024/456",
    "Bilinmeyen BAM 3. HD E. 2023/123 K. 2024/456",
    "Yargıtay E. 2023/123 K. 2024/456, E. 2025/789",
    "Yargıtay E. 2023/123 K. 2024/456, 23/1256",
    "Yargıtay E. 2023/123 E. 2024/456",
    "Yargıtay E. 2023/123 K. 2024/000",
    "Yargıtay E. 2023/123 K. 2024/456 29.02.2023",
    "Yargıtay E. 2023/123 K. 2024/456 12.03.2024 13.03.2024",
    "E. 2023/123 K. 2024/456 https://example.org/ictihat/123456",
    "E. 2023/123 K. 2024/456 https://mevzuat.adalet.gov.tr/ictihat/123456 https://mevzuat.adalet.gov.tr/ictihat/234567",
  ])("fazladan veya doğrulanamayan alanı sessizce atmaz: %s", (raw) => {
    expect(parseDecisionCitation(raw)).toHaveProperty("message");
  });
});
