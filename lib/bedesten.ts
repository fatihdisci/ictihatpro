import { decodeDocument } from "./document-content";
import { isCalendarDate, validateDateRange } from "./validation";
import { resolveChamber } from "./chambers";
import { postBedesten } from "./bedesten-http";

const BASE = "https://bedesten.adalet.gov.tr";
const SEARCH = "/emsal-karar/searchDocuments";
const DOCUMENT = "/emsal-karar/getDocumentContent";

export const COURT_TYPES = {
  YARGITAY: ["YARGITAYKARARI"],
  DANISTAY: ["DANISTAYKARAR"],
  ISTINAF: ["ISTINAFHUKUK"],
  KYB: ["KYB"],
  HEPSI: ["YARGITAYKARARI", "DANISTAYKARAR", "ISTINAFHUKUK", "KYB"],
} as const;

export type DecisionCourt = keyof typeof COURT_TYPES | "YARGITAY_ISTINAF";
export type DecisionCollection = (typeof COURT_TYPES)[keyof typeof COURT_TYPES][number];

async function post<T>(path: string, payload: unknown): Promise<T> {
  return postBedesten({ base: BASE, path, payload, errorPrefix: "Bedesten" });
}

function isoDate(value: string, end = false): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Tarih YYYY-AA-GG biçiminde olmalı");
  return `${value}T${end ? "23:59:59" : "00:00:00"}.000Z`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function decisionNo(direct: unknown, year: unknown, sequence: unknown): string | null {
  const value = text(direct);
  if (value) return value;
  return year && sequence ? `${year}/${sequence}` : null;
}

export function plausibleDecisionDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  let day: number;
  let month: number;
  let year: number;
  if (match) {
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  } else {
    const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!iso) return null;
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  }
  const maxYear = new Date().getFullYear() + 1;
  if (year < 1900 || year > maxYear || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (!isCalendarDate(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`)) return null;
  return `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}.${year}`;
}

export type DecisionSummary = {
  documentId: string;
  court: string | null;
  chamber: string | null;
  esasNo: string | null;
  kararNo: string | null;
  date: string | null;
  finalization: string | null;
};

export async function searchDecisions(params: {
  phrase: string;
  court: DecisionCourt;
  courtTypes?: readonly DecisionCollection[];
  chamber?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
}): Promise<{ total: number; decisions: DecisionSummary[] }> {
  // Bedesten "Sadece harf ve rakam" doğrulamasıyla `*` gibi karakterli
  // sorguların tamamını reddeder; AND/OR/NOT, çift tırnak, parantez ve /
  // canlıda kabul edilir. Sıralama alanı gönderilmez: varsayılan sıralama
  // alaka düzenidir, KARAR_TARIHI ise ilgisiz güncel kararları öne alır.
  validateDateRange(params.startDate, params.endDate);
  const phrase = params.phrase
    .replace(/[^\p{L}\p{N}\s"()/]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (phrase.length < 3) throw new Error("Arama ifadesi en az 3 karakter olmalı");
  const data: Record<string, unknown> = {
    pageSize: 10,
    pageNumber: Math.min(20, Math.max(1, params.page ?? 1)),
    itemTypeList:
      params.courtTypes?.length
        ? [...params.courtTypes]
        : params.court === "YARGITAY_ISTINAF"
          ? [...COURT_TYPES.YARGITAY, ...COURT_TYPES.ISTINAF]
          : COURT_TYPES[params.court] ?? COURT_TYPES.YARGITAY,
    phrase,
  };
  const chamber = resolveChamber(params.chamber);
  if (chamber) data.birimAdi = chamber;
  if (params.startDate) data.kararTarihiStart = isoDate(params.startDate);
  if (params.endDate) data.kararTarihiEnd = isoDate(params.endDate, true);

  return searchPage(data);
}

export async function searchByDecisionNumbers(params: {
  esasNo: string;
  kararNo: string;
  court?: keyof typeof COURT_TYPES;
  page: number;
}) {
  const data: Record<string, unknown> = {
    pageSize: 50,
    pageNumber: params.page,
    itemTypeList: COURT_TYPES[params.court ?? "HEPSI"],
  };
  for (const field of ["esasNo", "kararNo"] as const) {
    const [year, sequence] = params[field].split("/");
    data[`${field}Yil`] = Number(year);
    // Bazı kurul künyelerinde sıra daire kodu içerir (2023/9-1234).
    // Sayısal filtreye çevrilemeyen sıra, dönen künyede bire bir denetlenir.
    if (/^\d+$/.test(sequence)) data[`${field}Sira`] = Number(sequence);
  }
  return searchPage(data);
}

async function searchPage(data: Record<string, unknown>) {
  type Raw = {
    emsalKararList?: Array<Record<string, unknown>>;
    total?: number;
  };
  const result = await post<Raw>(SEARCH, {
    data,
    applicationName: "UyapMevzuat",
    paging: true,
  });

  if (!Array.isArray(result.emsalKararList) || result.total == null ||
      !Number.isSafeInteger(Number(result.total)) || Number(result.total) < 0) {
    throw new Error("Bedesten karar aramasında eksik sonuç bilgisi döndürdü.");
  }
  const decisions = (result.emsalKararList ?? [])
    .map((item): DecisionSummary => ({
      documentId: String(item.documentId ?? ""),
      court: text((item.itemType as { description?: unknown } | undefined)?.description),
      chamber: text(item.birimAdi),
      esasNo: decisionNo(item.esasNo, item.esasNoYil, item.esasNoSira),
      kararNo: decisionNo(item.kararNo, item.kararNoYil, item.kararNoSira),
      date: plausibleDecisionDate(item.kararTarihiStr) ?? plausibleDecisionDate(item.kararTarihi),
      finalization: text(item.kesinlesmeDurumu),
    }))
    .filter((item) => item.documentId.length > 0);
  return { total: Number(result.total), decisions };
}

export type DecisionDocument = {
  text: string;
  mimeType: string;
};

export async function getDecisionDocument(documentId: string): Promise<DecisionDocument> {
  if (!/^\d{4,20}$/.test(documentId)) throw new Error("Geçersiz documentId");
  const result = await post<{ content?: string; mimeType?: string }>(DOCUMENT, {
    data: { documentId },
    applicationName: "UyapMevzuat",
  });
  return decodeDocument(result.content, result.mimeType, "Karar");
}

// İlk iki künye numarasını etiketleriyle birlikte oku. Kararın devamındaki
// ilk derece, emsal veya bozma künyeleri belge kimliği olarak kullanılamaz.
function headerNumbers(body: string): { esasNo: string; kararNo: string } | null {
  const header = body.slice(0, 1800).toLocaleLowerCase("tr-TR")
    .replace(/[\\*_]/g, "").replace(/\s*([/-])\s*/g, "$1")
    .split(/\bgerekçe\b|\bmahkemesi\s*:|\bdava\s*:|\btaraflar aras[ıi]|\bistem(?:in)? (?:özeti|konusu)/u, 1)[0];
  const match = [...header.matchAll(/(?<![\d/-])\d{4}\/\d+(?:-\d+)*(?![\d/-])/g)].slice(0, 2);
  if (match.length !== 2) return null;
  const [first, second] = match;
  const before = header.slice(0, first.index);
  const between = header.slice(first.index + first[0].length, second.index);
  const after = header.slice(second.index + second[0].length);
  const prefix = /(?:^|[^\p{L}])(dosya|esas|karar|e|k)(?:\s*(?:say[ıi](?:s[ıi])?|numaras[ıi]|no(?:\.?su)?))?[.\s:]*$/u;
  const suffix = /^\s*(esas|karar|e|k)(?!\p{L})/u;
  const roles = (a?: string, b?: string) => {
    if ((a?.startsWith("e") || a === "dosya") && b?.startsWith("k")) return { esasNo: first[0], kararNo: second[0] };
    if (a?.startsWith("k") && (b?.startsWith("e") || b === "dosya")) return { esasNo: second[0], kararNo: first[0] };
    return null;
  };
  return roles(before.match(prefix)?.[1], between.match(prefix)?.[1]) ??
    roles(between.match(suffix)?.[1], after.match(suffix)?.[1]);
}

export function verifyDecisionDocument(summary: Pick<DecisionSummary, "esasNo" | "kararNo">, body: string): {
  verified: boolean;
  reason?: string;
} {
  if (!summary.esasNo || !summary.kararNo) return { verified: false, reason: "Esas/karar numarası eksik" };
  const identity = headerNumbers(body);
  if (!identity || identity.esasNo !== summary.esasNo.replace(/\s/g, "") ||
      identity.kararNo !== summary.kararNo.replace(/\s/g, "")) {
    return { verified: false, reason: "Belgenin başlığındaki esas ve karar numaraları künyeyle doğrulanamadı." };
  }
  if (body.trim().length < 300) return { verified: false, reason: "Karar metni olağandışı kısa" };
  return { verified: true };
}
