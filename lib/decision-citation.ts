import type { DecisionSummary } from "./bedesten";
import { resolveChamber } from "./chambers";
import { isCalendarDate } from "./validation";

type CitationCourt = "YARGITAY" | "DANISTAY" | "ISTINAF" | "KYB";

export type DecisionCitation = {
  esasNo: string;
  kararNo: string;
  court?: CitationCourt;
  chamber?: string;
  date?: string;
  documentId?: string;
};

type Authority = Pick<DecisionCitation, "court" | "chamber">;
type ParseResult = { citation: DecisionCitation } | { message: string };

const INVALID_NUMBERS = "Esas ve karar numaralarını E. 2023/123 ve K. 2024/456 biçiminde yazın.";
const INVALID_AUTHORITY = "Künyedeki mahkeme veya daire tanınmadı. Yargıtay, Danıştay, BAM hukuk veya kanun yararına bozma künyesi girin.";
const NUMBER = String.raw`\d{4}\s*\/\s*\d{1,10}(?:\s*-\s*\d{1,10})*`;
const LABEL = String.raw`(?:esas|karar|e|k)(?:\.?\s*(?:numarasi|nosu|no))?`;
const SEP = String.raw`[\s.,:;()·]*`;
const BETWEEN_NUMBERS = String.raw`${SEP}(?:ve\s+)?`;
const PREFIX_NUMBERS = new RegExp(String.raw`(?<![a-z0-9/])(${LABEL})${SEP}(${NUMBER})${BETWEEN_NUMBERS}(${LABEL})${SEP}(${NUMBER})(?![0-9/-])`);
const SUFFIX_NUMBERS = new RegExp(String.raw`(?<![0-9/-])(${NUMBER})${SEP}(${LABEL})${BETWEEN_NUMBERS}(${NUMBER})${SEP}(${LABEL})(?![a-z0-9])`);
const NUMBER_ONLY = new RegExp(String.raw`^${NUMBER}$`);
const DATE = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})`;
const DATED_CLAUSE = new RegExp(String.raw`(?<![0-9/-])(?:(?:karar\s*tarihi|tarih|\bt\b)\s*[:.]?\s*)?(${DATE})(?![0-9/-])(?:\s+(?:tarihli|t\b\.?))?`, "g");
const OFFICIAL_LINK = /^https:\/\/mevzuat\.adalet\.gov\.tr\/ictihat\/(\d{4,20})\/?$/i;
const BAM_HEAD = /^(?:([a-z]+) )?(?:bam|b a m|bolge adliye mahkemesi)(?: hukuk(?: mahkemesi)?(?: karar(?:i|lari))?| karar(?:i|lari))?(?: |$)/;

const BAM_CITIES = new Set(
  ("adana adiyaman afyonkarahisar agri aksaray amasya ankara antalya ardahan artvin aydin balikesir bartin batman bayburt bilecik bingol bitlis bolu burdur bursa canakkale cankiri corum denizli diyarbakir duzce edirne elazig erzincan erzurum eskisehir gaziantep giresun gumushane hakkari hatay igdir isparta istanbul izmir kahramanmaras karabuk karaman kars kastamonu kayseri kirikkale kirklareli kirsehir kilis kocaeli konya kutahya malatya manisa mardin mersin mugla mus nevsehir nigde ordu osmaniye rize sakarya samsun sanliurfa siirt sinop sivas sirnak tekirdag tokat trabzon tunceli usak van yalova yozgat zonguldak").split(" ")
);

function fold(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("tr-TR")
    .normalize("NFD").replace(/\p{M}/gu, "").replace(/ı/g, "i");
}

function words(value: string): string {
  return fold(value).replace(/[.,:;()·–—]/g, " ").replace(/\s+/g, " ").trim();
}

function normalizedNumber(value: string): string | null {
  if (!NUMBER_ONLY.test(value)) return null;
  const [year, index] = value.replace(/\s/g, "").split("/");
  const segments = index.split("-").map((segment) => segment.replace(/^0+(?=\d)/, ""));
  if (year[0] === "0" || segments.some((segment) => segment === "0")) return null;
  return `${year}/${segments.join("-")}`;
}

function normalizedDate(value: string): string | null {
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const local = value.match(/^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/);
  if (!iso && !local) return null;
  const [year, month, day] = iso ? [iso[1], iso[2], iso[3]] : [local![4], local![3], local![1]];
  const paddedMonth = month.padStart(2, "0");
  const paddedDay = day.padStart(2, "0");
  if (Number(year) < 1900 || !isCalendarDate(`${year}-${paddedMonth}-${paddedDay}`)) return null;
  return `${paddedDay}.${paddedMonth}.${year}`;
}

function parseAuthority(raw: string): Authority | null {
  let qualifier = words(raw).replace(/^(?:tc|t c)(?: |$)/, "");
  let court: CitationCourt | undefined;
  let city: string | undefined;
  const yargitay = qualifier.match(/^(?:yargitay|yarg)(?: karar(?:i|lari))?(?: |$)/);
  const danistay = qualifier.match(/^danistay(?: karar(?:i|lari))?(?: |$)/);
  const kyb = qualifier.match(/^(?:kyb|kanun yararina bozma)(?: karar(?:i|lari))?(?: |$)/);
  const istinaf = qualifier.match(/^istinaf(?: hukuk(?: mahkemesi)?)?(?: karar(?:i|lari))?(?: |$)/);
  if (yargitay) {
    court = "YARGITAY";
    qualifier = qualifier.slice(yargitay[0].length);
  } else if (danistay) {
    court = "DANISTAY";
    qualifier = qualifier.slice(danistay[0].length);
  } else if (kyb) {
    court = "KYB";
    qualifier = qualifier.slice(kyb[0].length);
  } else {
    // Kaynak kartında koleksiyon adı ve şehirli BAM dairesi birlikte yazılır.
    if (istinaf) {
      court = "ISTINAF";
      qualifier = qualifier.slice(istinaf[0].length);
    }
    const bam = qualifier.match(BAM_HEAD);
    if (bam) {
      court = "ISTINAF";
      city = bam[1];
      if (city && !BAM_CITIES.has(city)) return null;
      qualifier = qualifier.slice(bam[0].length);
    }
  }
  if (!qualifier) return { court, chamber: city ? `${city} bam` : undefined };

  const code = qualifier.replace(/ /g, "").toUpperCase();
  const decoded = /^(?:H\d{1,2}|C\d{1,2}|D\d{1,2}|[HCDBIV][A-Z]{2,3})$/.test(code)
    ? words(resolveChamber(code) ?? code)
    : qualifier;
  const numbered = decoded.match(/^(\d{1,2}) (hukuk d(?:airesi|aire)?|h ?d|ceza d(?:airesi|aire)?|c ?d|daire(?:si)?|d)$/);
  if (numbered) {
    const order = Number(numbered[1]);
    const kind = numbered[2];
    if (order === 0) return null;
    if (kind.startsWith("h") && court !== "DANISTAY" && (court !== "YARGITAY" || order <= 23)) {
      return { court, chamber: `${city ? `${city} bam ` : ""}${order}. hukuk dairesi` };
    }
    if (kind.startsWith("c") && court !== "ISTINAF" && court !== "DANISTAY" && order <= 23) {
      return { court, chamber: `${order}. ceza dairesi` };
    }
    if (kind.startsWith("d") && (!court || court === "DANISTAY") && order <= 17) {
      return { court: "DANISTAY", chamber: `${order}. daire` };
    }
    return null;
  }

  const generalChamber = /^(?:hukuk genel kurulu|ceza genel kurulu|(?:(?:ictihadi|ictihatlari) birlestirme )?buyuk genel kurulu|hukuk daireleri baskanlar kurulu|ceza daireleri baskanlar kurulu)$/;
  if (generalChamber.test(decoded) && (!court || court === "YARGITAY")) {
    return { court: "YARGITAY", chamber: decoded.replace(/^(?:ictihadi|ictihatlari) birlestirme /, "") };
  }
  const administrativeChamber = /^(?:idare dava daireleri kurulu|vergi dava daireleri kurulu|buyuk gen kur|ic(tihatlari)? birlestirme kurulu|idari isler kurulu|baskanlar kurulu)$/;
  if (administrativeChamber.test(decoded) && (!court || court === "DANISTAY")) return { court: "DANISTAY", chamber: decoded };
  return null;
}

function matchNumbers(input: string) {
  const prefix = input.match(PREFIX_NUMBERS);
  const suffix = prefix ? null : input.match(SUFFIX_NUMBERS);
  const match = prefix ?? suffix;
  if (!match || match.index == null) return null;
  const [firstLabel, firstNumber, secondLabel, secondNumber] = prefix
    ? [match[1], match[2], match[3], match[4]]
    : [match[2], match[1], match[4], match[3]];
  if (firstLabel[0] === secondLabel[0]) return null;
  const esasNo = normalizedNumber(firstLabel[0] === "e" ? firstNumber : secondNumber);
  const kararNo = normalizedNumber(firstLabel[0] === "k" ? firstNumber : secondNumber);
  if (!esasNo || !kararNo) return null;
  return { esasNo, kararNo, remainder: `${input.slice(0, match.index)} ${input.slice(match.index + match[0].length)}` };
}

export function parseDecisionCitation(raw: string): ParseResult {
  if (raw.trim().length > 1000) return { message: "Karar künyesi en fazla 1000 karakter olabilir." };
  let documentId: string | undefined;
  let invalidLink = false;
  const withoutLink = raw.replace(/https?:\/\/[^\s<>()[\],;]+/gi, (link) => {
    const match = link.replace(/\.$/, "").match(OFFICIAL_LINK);
    if (!match || documentId) invalidLink = true;
    else documentId = match[1];
    return " ";
  });
  if (invalidLink) return { message: "Künyede yalnızca bir Bedesten karar bağlantısı kullanılabilir." };

  let date: string | undefined;
  let invalidDate = false;
  const withoutDate = fold(withoutLink).replace(DATED_CLAUSE, (_clause, dateText: string) => {
    const normalized = normalizedDate(dateText);
    if (!normalized || date) invalidDate = true;
    else date = normalized;
    return " ";
  });
  if (invalidDate) return { message: "Künyede tek bir geçerli karar tarihi olmalı." };

  const numbers = matchNumbers(withoutDate);
  if (!numbers) return { message: INVALID_NUMBERS };
  const authority = parseAuthority(numbers.remainder);
  if (!authority) return { message: INVALID_AUTHORITY };
  return { citation: { esasNo: numbers.esasNo, kararNo: numbers.kararNo, ...authority, date, documentId } };
}

export function matchesDecisionCitation(citation: DecisionCitation, row: DecisionSummary): boolean {
  if (citation.documentId && citation.documentId !== row.documentId) return false;
  if (!row.esasNo || normalizedNumber(row.esasNo.trim()) !== citation.esasNo) return false;
  if (!row.kararNo || normalizedNumber(row.kararNo.trim()) !== citation.kararNo) return false;
  if (citation.date && (!row.date || normalizedDate(row.date.trim()) !== citation.date)) return false;
  if (citation.court && (!row.court || parseAuthority(row.court)?.court !== citation.court)) return false;
  if (!citation.chamber) return true;
  if (!row.chamber) return false;
  const chamber = parseAuthority(row.chamber)?.chamber ?? parseAuthority(`${row.court ?? ""} ${row.chamber}`)?.chamber;
  if (!chamber) return false;
  if (citation.chamber.endsWith(" bam")) return chamber.startsWith(`${citation.chamber} `) || chamber === citation.chamber;
  if ((!citation.court || citation.court === "ISTINAF") && !citation.chamber.includes(" bam ")) {
    return chamber === citation.chamber || chamber.endsWith(` bam ${citation.chamber}`);
  }
  return chamber === citation.chamber;
}
