import {
  getDecisionDocument, searchByDecisionNumbers, verifyDecisionDocument,
  type DecisionDocument, type DecisionSummary,
} from "./bedesten";
import { readDecisionCache, writeDecisionCache } from "./cache";
import { matchesDecisionCitation, parseDecisionCitation } from "./decision-citation";

export type DecisionLookupResult =
  | { status: "found"; decision: DecisionSummary; document: DecisionDocument }
  | { status: "not_found" }
  | { status: "ambiguous"; candidates: DecisionSummary[] }
  | { status: "invalid"; message: string }
  | { status: "unverified"; decision: DecisionSummary; message: string };

type DocumentIdentity = Pick<DecisionSummary, "documentId" | "esasNo" | "kararNo">;
type DocumentCheck =
  | { status: "verified"; document: DecisionDocument }
  | { status: "unverified"; message: string };

export async function readVerifiedDecisionDocument(identity: DocumentIdentity): Promise<DocumentCheck> {
  const cached = await readDecisionCache(identity.documentId);
  if (cached && verifyDecisionDocument(identity, cached.text).verified) {
    return { status: "verified", document: cached };
  }
  const document = await getDecisionDocument(identity.documentId);
  const check = verifyDecisionDocument(identity, document.text);
  if (!check.verified) {
    return { status: "unverified", message: check.reason ?? "Karar metni künyeyle doğrulanamadı." };
  }
  await writeDecisionCache(identity.documentId, document);
  return { status: "verified", document };
}

export async function lookupDecision(raw: string): Promise<DecisionLookupResult> {
  const parsed = parseDecisionCitation(raw);
  if ("message" in parsed) return { status: "invalid", message: parsed.message };
  const citation = parsed.citation;
  const seen = new Set<string>();
  const candidates: DecisionSummary[] = [];
  // İki numaranın birlikte aranması genelde tek satır döndürür. Eksik bir
  // sonuç sayfasından "bulunamadı" veya tekil eşleşme sonucu çıkarmayız.
  let total: number | undefined;
  for (let page = 1; page <= 4; page++) {
    const response = await searchByDecisionNumbers({ ...citation, page });
    if (total !== undefined && total !== response.total) break;
    total = response.total;
    const previousCount = seen.size;
    for (const row of response.decisions) {
      if (!/^\d{4,20}$/.test(row.documentId)) throw new Error("Bedesten geçersiz bir belge kimliği döndürdü.");
      if (seen.has(row.documentId)) continue;
      seen.add(row.documentId);
      if (matchesDecisionCitation(citation, row)) candidates.push(row);
    }
    if (seen.size === response.total) {
      if (!candidates.length) return { status: "not_found" };
      if (candidates.length > 1) return { status: "ambiguous", candidates };
      const decision = candidates[0];
      const checked = await readVerifiedDecisionDocument(decision);
      if (checked.status === "unverified") return { ...checked, decision };
      return { status: "found", decision, document: checked.document };
    }
    if (previousCount === seen.size || seen.size > response.total) break;
  }
  throw new Error("Bedesten sonuçlarının tamamı doğrulanamadı. Künyeyi kontrol edip yeniden deneyin.");
}
