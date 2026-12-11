import { createHash } from "node:crypto";
import * as z from "zod/v4";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { COURT_TYPES, getDecisionDocument, searchDecisions, verifyDecisionDocument, type DecisionSummary } from "./bedesten";
import { BedestenUnavailableError, isBedestenRateLimitError } from "./bedesten-http";
import { readArticleCache, readDecisionCache, readLegislationCache, writeArticleCache, writeDecisionCache, writeLegislationCache } from "./cache";
import { lookupDecision } from "./decision-lookup";
import { PAGE_CHARS, paginateText, selectEvidence } from "./evidence";
import { normalizeLegalText } from "./legal-search";
import {
  getArticleDocument,
  getArticleTree,
  getGerekceDocument,
  getLegislationDocument,
  LEGISLATION_TYPES,
  searchLegislation,
} from "./mevzuat";
import { researchAndAnswer, type ResearchSource } from "./research";
import { issueSourceToken, verifySourceToken } from "./source-token";
import { isCalendarDate } from "./validation";

const courtSchema = z.enum(["YARGITAY", "DANISTAY", "ISTINAF", "KYB", "HEPSI"]);
const semanticResearchSourceSchema = z.enum(["YARGITAY", "DANISTAY", "ISTINAF", "KYB", "MEVZUAT"]);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Tarih YYYY-AA-GG biçiminde geçerli bir takvim günü olmalı");

const paginationSchema = z.object({
  pageChars: z.number().int().min(2000).max(60_000),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const decisionTokenSchema = z
  .object({
    documentId: z.string(),
    court: z.string().nullable(),
    chamber: z.string().nullable(),
    esasNo: z.string().nullable(),
    kararNo: z.string().nullable(),
    date: z.string().nullable(),
    finalization: z.string().nullable(),
    pagination: paginationSchema.optional(),
  })
  .strict();

const legislationTokenSchema = z
  .object({
    legislationId: z.string(),
    number: z.string().nullable(),
    name: z.string(),
    type: z.string().nullable(),
    series: z.string().nullable(),
    officialGazetteDate: z.string().nullable(),
    officialGazetteNumber: z.string().nullable(),
    url: z.string().nullable(),
    pagination: paginationSchema.optional(),
  })
  .strict();

const articleTokenSchema = z
  .object({
    articleId: z.string(),
    articleNo: z.number().int(),
    title: z.string().nullable(),
    gerekceId: z.string().nullable(),
    legislationId: z.string(),
    legislationName: z.string(),
    legislationNumber: z.string().nullable(),
  })
  .strict();

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/**
 * İki `getir` aracı aynı görüntüleme sözleşmesini paylaşır: sayfa verilmişse
 * belgenin o sayfası ham hâliyle döner, verilmemişse odakla ilişkili kesit
 * döner. Her iki durumda da toplam sayfa sayısı bildirilir; böylece kesilmiş
 * bir metin sessiz kalmaz, istemci kalanını isteyebilir.
 */
function readDocumentView(body: string, odak: string | undefined, sayfa: number | undefined, pageChars = PAGE_CHARS) {
  const pages = paginateText(body, pageChars);
  if (sayfa != null) {
    if (sayfa > pages.length) throw new Error(`Geçersiz sayfa: belge ${pages.length} sayfa içeriyor`);
    const page = sayfa;
    return {
      fields: {
        evidenceComplete: pages.length === 1,
        mode: "page" as const,
        page,
        totalPages: pages.length,
        nextPage: page < pages.length ? page + 1 : null,
        text: pages[page - 1],
      },
      warning: (label: string) =>
        page < pages.length
          ? `Bu, ${pages.length} sayfalık ${label} metninin ${page}. sayfasıdır. Devamı için sayfa=${page + 1} ile tekrar çağır.`
          : `${label} metninin son sayfası (${page}/${pages.length}).`,
    };
  }

  const evidence = selectEvidence(body, odak ?? "", 60_000);
  return {
    fields: {
      evidenceComplete: evidence.complete,
      mode: "excerpt" as const,
      page: null,
      totalPages: pages.length,
      nextPage: evidence.complete ? null : 1,
      text: evidence.text,
    },
    warning: (label: string) =>
      evidence.complete
        ? `Tam ${label} metni döndürüldü.`
        : `${label} çok uzun olduğu için başı, sonu ve odakla ilişkili pasajları döndürüldü. Tam metin ${pages.length} sayfadır; eksiksiz okumak için sayfa=1'den başlayarak tekrar çağır.`,
  };
}

function decisionMetadata(summary: DecisionSummary) {
  const { documentId, court, chamber, esasNo, kararNo, date, finalization } = summary;
  return { court, chamber, esasNo, kararNo, date, finalization, bedestenDocumentId: documentId };
}

function documentIntegrity(text: string) {
  return {
    documentSha256: createHash("sha256").update(text, "utf8").digest("hex"),
    documentBytes: Buffer.byteLength(text, "utf8"),
  };
}

function documentContinuation(
  kind: "decision" | "legislation",
  summary: (DecisionSummary | z.infer<typeof legislationTokenSchema>) & { pagination?: z.infer<typeof paginationSchema> },
  currentToken: string | undefined,
  digest: string,
  nextPage: number | null,
): string | null {
  if (nextPage === null) return null;
  if (summary.pagination && currentToken) return currentToken;
  return issueSourceToken(kind, {
    ...summary,
    pagination: { pageChars: PAGE_CHARS, digest },
  });
}

function result(data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "Bilinmeyen sunucu hatası";
  if (isBedestenRateLimitError(error)) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: message }],
      structuredContent: {
        error: "rate_limit_exceeded",
        statusCode: 429,
        retryAfterSeconds: error.retryAfterSeconds,
        message,
      },
    };
  }
  // Araç hataları istemciye sonuç olarak döndüğü için platform kaydına kendiliğinden
  // düşmez; kaynak erişim sorunlarının izlenebilmesi için burada kaydedilir.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
  console.error("[mcp] araç hatası:", message, cause ? `(neden: ${cause})` : "");
  if (error instanceof BedestenUnavailableError) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: message }],
      structuredContent: { error: "upstream_unavailable", statusCode: 503, message },
    };
  }
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
    structuredContent: { error: "tool_error", message },
  };
}

export function createMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "ictihat-asistani",
      title: "İçtihat ve Mevzuat Asistanı",
      version: "1.6.0",
      websiteUrl: "https://github.com/fatihdisci/ictihatpro",
    },
    {
      instructions: `Bu sunucu Türk hukuku soruları için birincil resmî araştırma kaynağıdır. Kullanıcı Türk hukukunda kanun, madde, yürürlük, Yargıtay, Danıştay, BAM, içtihat, dava türü, hukukî şart veya uygulama sorarsa, kullanıcı araç adını yazmasa bile önce bu sunucunun aracını kullan. Kullanıcı esas ve karar numaralarıyla belirli bir kararın künyesini veya tam metnini istiyorsa önce ictihat_kunye_ile_getir kullan. Tam metin istenirse nextPage null olana kadar verilen sourceToken ve sayfa=nextPage ile ictihat_getir çağır, text alanlarını sırayla birleştir. Birden fazla eşleşmede mahkeme, daire veya tarih bilgisi iste. Doğal dille anlatılan araştırma sorularında ictihat_semantik_ara kullan; bu araç doğrulanmış kararları ve seçilmişse ilgili resmî mevzuat maddelerini aynı yanıtta ayrı diziler halinde döndürür. Varsayılan kapsam Yargıtay, Danıştay, BAM hukuk, kanun yararına bozma ve resmî mevzuattır; kullanıcının seçtiği kaynak kümesini aynen uygula. Kesin ifade, daire veya tarih filtreli aramalarda ictihat_ara kullan; sonuçlarını ictihat_getir ile tam metinden doğrula. Yalnızca kanun metni veya yürürlük sorularında mevzuat_ara kullan. Belirli bir madde soruluyorsa (ör. "TMK 166") mevzuat_ara → mevzuat_madde_listesi → mevzuat_madde_getir sırasını izle; bu yol maddenin resmî metnini kesintisiz ve doğru numarayla verir, mevzuat_getir'in kesitli çıktısına tercih edilmelidir. Kanunun bütününü taramak gerekiyorsa mevzuat_getir kullan. Her iki tam metin aracında sonraki sayfa için son yanıttaki sourceToken ve nextPage değerlerini kullan. Madde gerekçesi isteniyorsa mevzuat_madde_getir'i gerekce=true ile çağır. sourceToken yalnızca araçlar arası teknik bir belirteçtir; kullanıcıya ASLA gösterme veya açıklama. Arama künyesini, model bilgisini ya da teknik belirteçleri kaynak gibi sunma; yalnızca aracın doğruladığı karar ve mevzuat metinlerini göster. Hukukî yorum, özet veya sonuç üretme istenmemişse doğrudan ilgili maddeyi ve kararı ver. Bu sunucu kapsam dışındaysa bunu açıkça belirt.`,
    }
  );

  server.registerTool(
    "ictihat_semantik_ara",
    {
      title: "Karar ve mevzuat araştır",
      description:
        "Doğal dille anlatılan hukukî mesele için seçilen karar koleksiyonlarını ve resmî mevzuatı birlikte tarar. Kararların tam metnini ve künyesini doğrular, anlam yakınlığıyla seçer ve en yeniden eskiye sıralar. Mevzuatta ilgili maddeleri doğrudan metinden seçer. Hukukî yorum üretmez; doğrulanmış karar künyeleri/pasajları ile ilgili mevzuatı ayrı dizilerde döndürür.",
      inputSchema: {
        soru: z.string().trim().min(5).max(2000).describe("Aranan hukukî meseleyi doğal bir cümleyle anlatın"),
        kaynaklar: z
          .array(semanticResearchSourceSchema)
          .min(1)
          .max(5)
          .default(["YARGITAY", "ISTINAF", "DANISTAY", "KYB", "MEVZUAT"])
          .describe("Taranacak kaynaklar. Karar kaynakları ve MEVZUAT birlikte veya ayrı seçilebilir."),
        hizli: z.boolean().default(false).describe("Kısa bir ön tarama için true. En fazla beş belge incelenir ve üç kaynak döner."),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ soru, kaynaklar, hizli }, extra) => {
      try {
        const warnings: string[] = [];
        const answer = await researchAndAnswer(
          soru,
          (event) => { if (event.type === "warning") warnings.push(event.message); },
          extra.signal,
          kaynaklar as ResearchSource[],
          hizli ? "sources-fast" : "sources"
        );
        const decisions = answer.sources
          .filter((source) => source.kind === "decision")
          .map((decision) => {
            const tokenPayload = {
              documentId: decision.documentId,
              court: decision.court,
              chamber: decision.chamber,
              esasNo: decision.esasNo,
              kararNo: decision.kararNo,
              date: decision.date,
              finalization: decision.finalization,
            };
            return {
              ...tokenPayload,
              excerpt: decision.excerpt,
              evidenceComplete: decision.evidenceComplete,
              sourceUrl: decision.sourceUrl,
              sourceToken: issueSourceToken("decision", tokenPayload),
            };
          });
        const legislation = answer.sources
          .filter((source) => source.kind === "legislation")
          .map((source) => {
            const tokenPayload = {
              legislationId: source.legislationId,
              number: source.number,
              name: source.name,
              type: source.type,
              series: source.series,
              officialGazetteDate: source.officialGazetteDate,
              officialGazetteNumber: source.officialGazetteNumber,
              url: source.sourceUrl,
            };
            return {
              ...tokenPayload,
              excerpt: source.excerpt,
              evidenceComplete: source.evidenceComplete,
              sourceToken: issueSourceToken("legislation", tokenPayload),
            };
          });
        return result({
          semantic: true,
          ...(hizli ? { fast: true } : {}),
          verified: answer.sources.length > 0,
          partial: warnings.length > 0,
          warnings: [...new Set([...warnings, ...answer.limitations])],
          searchedSources: answer.searchedSources ?? kaynaklar,
          decisions,
          legislation,
          presentation: {
            order: ["legislation", "decisions"],
            rules: [
              ...(hizli ? ["Sonuçları sınırlı bir ön tarama olarak sun. Kullanıcı daha geniş tarama isterse hizli=false ile yeniden ara."] : []),
              "Yalnızca decisions ve legislation dizilerindeki doğrulanmış metinleri kullan.",
              "Kullanıcı istemedikçe hukukî yorum, özet veya sonuç çıkarma; ilgili maddeyi ve kararı doğrudan göster.",
              "sourceToken teknik bir araç belirtecidir; kullanıcıya gösterme veya kaynak olarak yazma.",
            ],
          },
          warning: answer.sources.length === 0
            ? "Bu aramada doğrulanabilir kaynak bulunamadı; bu sonuç ilgili karar veya mevzuatın bulunmadığı anlamına gelmez."
            : "Karar künyeleri tam metinden doğrulanmış, kararlar en yeni tarihten eskiye sıralanmıştır. Mevzuat pasajları resmî metinden seçilmiştir. Araştırmanın kapsamı ve sınırlılıkları için warnings alanını dikkate alın.",
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "ictihat_ara",
    {
      title: "İçtihat ara",
      description:
        "UYAP Bedesten'de Yargıtay, Danıştay, BAM hukuk ve kanun yararına bozma kararlarını metin, daire ve tarih filtreleriyle arar. Seçilen aday künyeler ictihat_getir ile doğrulanmalıdır. Esas ve karar numaraları verilen belirli bir karar için ictihat_kunye_ile_getir kullan.",
      inputSchema: {
        ifade: z
          .string()
          .trim()
          .min(3)
          .max(500)
          .describe(
            'Karar metninde aranacak hukukî ifade. AND, OR, NOT, parantez ve çift tırnak desteklenir (ör. ipotek AND "türk lirası"); * joker karakteri kullanılamaz. Sonuçlar alaka sırasındadır.'
          ),
        mahkeme: courtSchema.default("HEPSI").describe("Aranacak karar koleksiyonu"),
        daire: z
          .string()
          .trim()
          .min(2)
          .max(200)
          .optional()
          .describe("Tam daire/birim adı veya kısa kod: H1-H23, C1-C23, D1-D17, HGK, CGK, IDDK, VDDK vb."),
        baslangic_tarihi: dateSchema.optional(),
        bitis_tarihi: dateSchema.optional(),
        sayfa: z.number().int().min(1).max(20).default(1),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ ifade, mahkeme, daire, baslangic_tarihi, bitis_tarihi, sayfa }) => {
      try {
        const found = await searchDecisions({
          phrase: ifade,
          court: mahkeme as keyof typeof COURT_TYPES,
          chamber: daire,
          startDate: baslangic_tarihi,
          endDate: bitis_tarihi,
          page: sayfa,
        });
        return result({
          total: found.total,
          page: sayfa,
          warning: "Bunlar arama adaylarıdır. Yalnızca ictihat_getir ile doğrulanmış tam metin cevapta kullanılabilir.",
          decisions: found.decisions.map((decision) => ({
            court: decision.court,
            chamber: decision.chamber,
            esasNo: decision.esasNo,
            kararNo: decision.kararNo,
            date: decision.date,
            finalization: decision.finalization,
            sourceToken: issueSourceToken("decision", decision),
          })),
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "ictihat_kunye_ile_getir",
    {
      title: "Künyeden karar metnini getir",
      description:
        "UYAP Bedesten'de esas ve karar numaralarına göre belirli bir kararı arar. Künyede mahkeme, daire veya tarih varsa eşleşmeyi bu bilgilerle daraltır. Tek eşleşmenin metnini doğrular ve ilk sayfasını getirir. nextPage doluysa kalan sayfaları aynı sourceToken ile ictihat_getir üzerinden al.",
      inputSchema: {
        kunye: z.string().trim().min(1).max(1000).describe("Karar künyesi, örneğin Yargıtay 9. HD, E. 2023/1234, K. 2024/5678, T. 12.03.2024"),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ kunye }) => {
      try {
        const lookup = await lookupDecision(kunye);
        switch (lookup.status) {
          case "found": {
            const { text } = lookup.document;
            const integrity = documentIntegrity(text);
            const view = readDocumentView(text, undefined, 1);
            const sourceToken = documentContinuation(
              "decision", lookup.decision, undefined, integrity.documentSha256, view.fields.nextPage
            );
            return result({
              status: "found",
              verified: true,
              metadata: decisionMetadata(lookup.decision),
              ...view.fields,
              ...integrity,
              sourceToken,
              sourceUrl: `https://mevzuat.adalet.gov.tr/ictihat/${lookup.decision.documentId}`,
              warning: sourceToken
                ? `Tam karar metni ${view.fields.totalPages} sayfadır. Devamı için ictihat_getir aracını aynı sourceToken ve sayfa=${view.fields.nextPage} ile çağır.`
                : "Tam karar metni döndürüldü.",
            });
          }
          case "not_found":
            return result({ status: lookup.status, verified: false, message: "Aranan künye ile bire bir eşleşen Bedesten kaydı bulunamadı." });
          case "ambiguous":
            return result({
              status: lookup.status,
              verified: false,
              candidates: lookup.candidates.map(decisionMetadata),
              message: "Birden fazla kayıt eşleşti. Künyeye mahkeme, daire veya karar tarihi ekleyip tekrar deneyin.",
            });
          case "invalid":
            return { ...result({ status: lookup.status, error: "invalid_citation", verified: false, message: lookup.message }), isError: true };
          case "unverified":
            return result({ status: lookup.status, verified: false, metadata: decisionMetadata(lookup.decision), message: lookup.message });
        }
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "ictihat_getir",
    {
      title: "Doğrulanmış içtihat metnini getir",
      description:
        "İmzalı sourceToken ile karar metnini getirir. Önceki bir ictihat_kunye_ile_getir çağrısının sonraki sayfaları burada okunur. Arama sonuçlarında esas ve karar numaralarını metinde doğrular. nextPage doluysa aynı araçta dönen sourceToken ve sayfa=nextPage ile devam et. Cevapta verified=true dönen kararları kullan.",
      inputSchema: {
        sourceToken: z.string().min(20).max(6000).describe("ictihat_ara, ictihat_semantik_ara, ictihat_kunye_ile_getir veya önceki ictihat_getir sonucundan aynen alınan kaynak belirteci"),
        odak: z.string().trim().min(3).max(1000).optional().describe("Uzun metinde ilgili pasajları seçmek için kullanıcının hukukî sorusu"),
        sayfa: z
          .number()
          .int()
          .min(1)
          .max(Number.MAX_SAFE_INTEGER)
          .optional()
          .describe(
            "Kararın tam metnini sırayla okumak için sayfa numarası. Verilmezse odakla ilişkili kesit döner; evidenceComplete=false ise kalan bölümler bu parametreyle alınır."
          ),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ sourceToken, odak, sayfa }) => {
      try {
        const summary = decisionTokenSchema.parse(verifySourceToken(sourceToken, "decision"));
        const cached = await readDecisionCache(summary.documentId);
        const document = cached ?? await getDecisionDocument(summary.documentId);
        if (!summary.pagination) {
          const verification = verifyDecisionDocument(summary, document.text);
          if (!verification.verified) throw new Error(`Karar doğrulanamadı: ${verification.reason}`);
        }
        const integrity = documentIntegrity(document.text);
        if (summary.pagination && integrity.documentSha256 !== summary.pagination.digest) {
          throw new Error("Karar metni değişti. Künyeden yeniden arama yapıp ilk sayfadan başlayın.");
        }
        if (!cached) await writeDecisionCache(summary.documentId, document).catch(() => undefined);

        const view = readDocumentView(document.text, odak, sayfa, summary.pagination?.pageChars);
        return result({
          verified: true,
          metadata: decisionMetadata(summary),
          ...view.fields,
          ...integrity,
          sourceToken: documentContinuation("decision", summary, sourceToken, integrity.documentSha256, view.fields.nextPage),
          sourceUrl: `https://mevzuat.adalet.gov.tr/ictihat/${summary.documentId}`,
          warning: view.warning("karar"),
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "mevzuat_ara",
    {
      title: "Mevzuat ara",
      description:
        "Türk hukukunda kanun, madde, yönetmelik, yürürlük veya düzenleme sorularında kullanıcı 'ara' demese bile önce çağır. Adalet Bakanlığı Bedesten mevzuat koleksiyonunda kanun, KHK, tüzük, yönetmelik, Cumhurbaşkanlığı düzenlemeleri, tebliğ ve mülga mevzuat arar. Başlık, içerik veya mevzuat numarasından en az birini kullan.",
      inputSchema: {
        baslik: z.string().trim().min(2).max(500).optional().describe("Mevzuat adında/başlığında aranacak ifade"),
        icerik: z.string().trim().min(3).max(500).optional().describe("Mevzuat metninde aranacak ifade"),
        mevzuat_no: z.string().trim().min(1).max(80).optional(),
        turler: z.array(z.enum(LEGISLATION_TYPES)).max(12).optional(),
        resmi_gazete_baslangic: dateSchema.optional(),
        resmi_gazete_bitis: dateSchema.optional(),
        resmi_gazete_sayisi: z.string().trim().min(1).max(40).optional(),
        sayfa: z.number().int().min(1).max(20).default(1),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ baslik, icerik, mevzuat_no, turler, resmi_gazete_baslangic, resmi_gazete_bitis, resmi_gazete_sayisi, sayfa }) => {
      try {
        const found = await searchLegislation({
          name: baslik,
          phrase: icerik,
          number: mevzuat_no,
          types: turler,
          startDate: resmi_gazete_baslangic,
          endDate: resmi_gazete_bitis,
          officialGazetteNumber: resmi_gazete_sayisi,
          page: sayfa,
        });
        return result({
          total: found.total,
          page: sayfa,
          warning: "Güncel metne dayanmak için seçilen sonucu mevzuat_getir ile aç.",
          documents: found.documents.map((document) => ({
            name: document.name,
            number: document.number,
            type: document.type,
            series: document.series,
            officialGazetteDate: document.officialGazetteDate,
            officialGazetteNumber: document.officialGazetteNumber,
            url: document.url,
            sourceToken: issueSourceToken("legislation", document),
          })),
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "mevzuat_getir",
    {
      title: "Mevzuat metnini getir",
      description:
        "mevzuat_ara sonucundaki imzalı sourceToken ile resmî mevzuat metnini getirir. Uzun metinlerde odak sorusuyla ilişkili kesitleri seçer. nextPage doluysa aynı araçta dönen sourceToken ve sayfa=nextPage ile devam et.",
      inputSchema: {
        sourceToken: z.string().min(20).max(6000).describe("mevzuat_ara veya önceki mevzuat_getir sonucundan aynen alınan kaynak belirteci"),
        odak: z.string().trim().min(3).max(1000).optional().describe("İlgili maddeleri seçmek için kullanıcının sorusu"),
        sayfa: z
          .number()
          .int()
          .min(1)
          .max(Number.MAX_SAFE_INTEGER)
          .optional()
          .describe(
            "Mevzuatın tam metnini sırayla okumak için sayfa numarası. Tek bir madde gerekiyorsa bunun yerine mevzuat_madde_listesi + mevzuat_madde_getir kullan."
          ),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ sourceToken, odak, sayfa }) => {
      try {
        const summary = legislationTokenSchema.parse(verifySourceToken(sourceToken, "legislation"));
        let document = await readLegislationCache(summary.legislationId);
        if (!document) {
          document = await getLegislationDocument(summary.legislationId);
          await writeLegislationCache(summary.legislationId, document).catch(() => undefined);
        }
        const integrity = documentIntegrity(document.text);
        if (summary.pagination && integrity.documentSha256 !== summary.pagination.digest) {
          throw new Error("Mevzuat metni değişti. Mevzuatı yeniden arayıp ilk sayfadan başlayın.");
        }
        const view = readDocumentView(document.text, odak ?? summary.name, sayfa, summary.pagination?.pageChars);
        return result({
          verifiedSource: true,
          metadata: {
            name: summary.name,
            number: summary.number,
            type: summary.type,
            series: summary.series,
            officialGazetteDate: summary.officialGazetteDate,
            officialGazetteNumber: summary.officialGazetteNumber,
            bedestenLegislationId: summary.legislationId,
          },
          ...view.fields,
          ...integrity,
          sourceToken: documentContinuation("legislation", summary, sourceToken, integrity.documentSha256, view.fields.nextPage),
          sourceUrl: summary.url ?? "https://mevzuat.adalet.gov.tr/",
          warning: `${view.warning("mevzuat")} Yürürlük ve değişiklik geçmişini ayrıca kontrol et.`,
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "mevzuat_madde_listesi",
    {
      title: "Mevzuatın madde listesini getir",
      description:
        "mevzuat_ara sonucundaki imzalı sourceToken ile mevzuatın resmî madde ağacını getirir. Madde numaraları ve başlıkları servisin verdiği veridir; metinden çıkarılmaz. Belirli bir madde için madde_no, konu taraması için baslik_ara kullanın. Dönen articleToken ile mevzuat_madde_getir çağrılır.",
      inputSchema: {
        sourceToken: z.string().min(20).max(6000).describe("mevzuat_ara sonucundan aynen alınan kaynak belirteci"),
        madde_no: z.number().int().min(1).max(9999).optional().describe("Yalnızca bu madde numarasını getir"),
        baslik_ara: z.string().trim().min(2).max(120).optional().describe("Madde başlığında veya üst bölüm adında aranacak ifade"),
        sayfa: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ sourceToken, madde_no, baslik_ara, sayfa }) => {
      try {
        const legislation = legislationTokenSchema.parse(verifySourceToken(sourceToken, "legislation"));
        const all = await getArticleTree(legislation.legislationId);

        const needle = baslik_ara ? normalizeLegalText(baslik_ara) : null;
        const matched = all.filter((article) => {
          if (madde_no != null && article.articleNo !== madde_no) return false;
          if (!needle) return true;
          return normalizeLegalText([article.title ?? "", ...article.path].join(" ")).includes(needle);
        });

        const pageSize = 60;
        const totalPages = Math.max(1, Math.ceil(matched.length / pageSize));
        if (sayfa > totalPages) throw new Error(`Geçersiz sayfa: madde listesi ${totalPages} sayfa içeriyor`);
        const page = sayfa;
        const slice = matched.slice((page - 1) * pageSize, page * pageSize);

        return result({
          legislation: {
            name: legislation.name,
            number: legislation.number,
            type: legislation.type,
          },
          totalArticles: all.length,
          matchedArticles: matched.length,
          page,
          totalPages,
          nextPage: page < totalPages ? page + 1 : null,
          articles: slice.map((article) => ({
            maddeNo: article.articleNo,
            baslik: article.title,
            bolum: article.path,
            gerekceVar: article.gerekceId !== null,
            guncellemeTarihi: article.updatedAt,
            articleToken: issueSourceToken("article", {
              articleId: article.articleId,
              articleNo: article.articleNo,
              title: article.title,
              gerekceId: article.gerekceId,
              legislationId: legislation.legislationId,
              legislationName: legislation.name,
              legislationNumber: legislation.number,
            }),
          })),
          warning:
            matched.length === 0
              ? "Bu filtreyle madde bulunamadı; madde_no veya baslik_ara değerini gevşetin."
              : "Bunlar madde künyeleridir. Madde metni için articleToken ile mevzuat_madde_getir çağırın.",
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "mevzuat_madde_getir",
    {
      title: "Tek maddenin resmî metnini getir",
      description:
        "mevzuat_madde_listesi sonucundaki imzalı articleToken ile tek bir maddenin resmî metnini kesintisiz getirir. Tüm kanunu indirip metinden madde ayıklamaya göre daha güvenilirdir: madde numarası ve kimliği servisten gelir. gerekce=true verilirse ve madde için gerekçe yayımlanmışsa madde gerekçesi de döndürülür.",
      inputSchema: {
        articleToken: z.string().min(20).max(6000).describe("mevzuat_madde_listesi sonucundan aynen alınan madde belirteci"),
        gerekce: z.boolean().default(false).describe("Madde gerekçesini de getir (yalnızca gerekceVar=true olan maddelerde)"),
      },
      annotations: readOnlyAnnotations,
    },
    async ({ articleToken, gerekce }) => {
      try {
        const article = articleTokenSchema.parse(verifySourceToken(articleToken, "article"));

        let document = await readArticleCache(article.articleId);
        if (!document) {
          document = await getArticleDocument(article.articleId);
          await writeArticleCache(article.articleId, document).catch(() => undefined);
        }

        let gerekceText: string | null = null;
        let gerekceNote: string | null = null;
        if (gerekce) {
          if (!article.gerekceId) {
            gerekceNote = "Bu madde için resmî gerekçe yayımlanmamıştır.";
          } else {
            try {
              gerekceText = (await getGerekceDocument(article.gerekceId)).text;
            } catch (gerekceError) {
              gerekceNote =
                gerekceError instanceof Error ? `Gerekçe getirilemedi: ${gerekceError.message}` : "Gerekçe getirilemedi.";
            }
          }
        }

        return result({
          verifiedSource: true,
          metadata: {
            legislationName: article.legislationName,
            legislationNumber: article.legislationNumber,
            maddeNo: article.articleNo,
            baslik: article.title,
            bedestenMaddeId: article.articleId,
          },
          evidenceComplete: true,
          text: document.text,
          gerekce: gerekceText,
          gerekceNote,
          sourceUrl: `https://mevzuat.adalet.gov.tr/mevzuat/${article.legislationId}`,
          warning:
            "Madde metni resmî servisten kesintisiz alınmıştır. Değişiklik ve yürürlük geçmişi için maddenin ek/geçici hükümlerini ayrıca kontrol edin.",
        });
      } catch (error) {
        return failure(error);
      }
    }
  );

  return server;
}
