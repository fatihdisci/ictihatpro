import { describe, expect, it } from "vitest";
import { getDecisionDocument, searchDecisions, verifyDecisionDocument } from "../lib/bedesten";
import { lookupDecision } from "../lib/decision-lookup";
import { getLegislationDocument, searchLegislation } from "../lib/mevzuat";
import { relevantLegislationArticles } from "../lib/legal-search";

const live = process.env.LIVE_BEDESTEN === "1" ? describe : describe.skip;

live("Bedesten canlı uyumluluk", () => {
  it.each([
    ["Yargıtay 12. HD, E. 2022/9482, K. 2023/3369, T. 15.05.2023", "931940300"],
    ["Danıştay 8. Daire, E. 2016/5917, K. 2021/1583", "668583300"],
    ["İstanbul BAM 12. HD, E. 2020/22, K. 2022/1086", "1046347400"],
    ["Kanun Yararına Bozma Kararları · 3. Ceza Dairesi, 2016/15778 E., 2016/18282 K.", "287124400"],
  ])("künyeden bilinen kararı bulup yayımlanmış metnin tamamını getirir: %s", async (citation, id) => {
    const lookup = await lookupDecision(citation);
    expect(lookup.status).toBe("found");
    if (lookup.status !== "found") throw new Error("Beklenen karar doğrulanamadı");
    expect(lookup.decision.documentId).toBe(id);
    const direct = await getDecisionDocument(id);
    expect(lookup.document.text).toBe(direct.text);
  }, 90_000);

  it(
    "arama sonucunu indirip kimlik numaralarını metinde doğrular",
    async () => {
      const result = await searchDecisions({ phrase: "muvazaa", court: "YARGITAY", page: 1 });
      expect(result.decisions.length).toBeGreaterThan(0);
      const candidate = result.decisions[0];
      const document = await getDecisionDocument(candidate.documentId);
      expect(verifyDecisionDocument(candidate, document.text).verified).toBe(true);
    },
    60_000
  );

  it(
    "mevzuat arayıp resmî metni indirir",
    async () => {
      const result = await searchLegislation({ name: "Türk Borçlar Kanunu", number: "6098", types: ["KANUN"] });
      expect(result.documents.length).toBeGreaterThan(0);
      const document = await getLegislationDocument(result.documents[0].legislationId);
      expect(document.text.length).toBeGreaterThan(1000);
    },
    60_000
  );

  it(
    "boşanma tazminatı sorgusunu Türk Medeni Kanunu 174. maddeye indirger",
    async () => {
      const result = await searchLegislation({
        name: "Türk Medeni Kanunu",
        number: "4721",
        types: ["KANUN"],
      });
      const civilCode = result.documents.find((document) => document.number === "4721");
      expect(civilCode?.name.toLocaleLowerCase("tr-TR")).toContain("medeni kanunu");
      const document = await getLegislationDocument(civilCode!.legislationId);
      const excerpt = relevantLegislationArticles(document.text, "boşanma AND tazminat");
      expect(excerpt).toMatch(/MADDE\s+174/iu);
      expect(excerpt).not.toMatch(/MADDE\s+166/iu);
    },
    60_000
  );

  it(
    "konut ihtiyacı sorgusunu Türk Borçlar Kanunu'nun ilgili tahliye maddelerine indirger",
    async () => {
      const result = await searchLegislation({
        name: "Türk Borçlar Kanunu",
        number: "6098",
        types: ["KANUN"],
      });
      const obligationsCode = result.documents.find((document) => document.number === "6098");
      expect(obligationsCode?.name.toLocaleLowerCase("tr-TR")).toContain("borçlar kanunu");
      const document = await getLegislationDocument(obligationsCode!.legislationId);
      const excerpt = relevantLegislationArticles(document.text, "gereksinimi AND sona");
      expect(excerpt).toMatch(/MADDE\s+350/iu);
    },
    60_000
  );
});
