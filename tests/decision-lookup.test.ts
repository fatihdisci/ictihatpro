import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDecisionDocument, searchByDecisionNumbers, type DecisionSummary } from "../lib/bedesten";
import { readDecisionCache, writeDecisionCache } from "../lib/cache";
import { lookupDecision } from "../lib/decision-lookup";

vi.mock("../lib/bedesten", { spy: true });
vi.mock("../lib/cache");

const row: DecisionSummary = {
  documentId: "931940300", court: "Yargıtay Kararı", chamber: "12. Hukuk Dairesi",
  esasNo: "2022/9482", kararNo: "2023/3369", date: "15.05.2023", finalization: null,
};
const citation = "Yargıtay 12. Hukuk Dairesi, E. 2022/9482, K. 2023/3369";
const doc = { mimeType: "text/plain", text: "2022/9482 E. 2023/3369 K.\n" + "Karar metni. ".repeat(80) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(searchByDecisionNumbers).mockResolvedValue({ total: 1, decisions: [row] });
  vi.mocked(readDecisionCache).mockResolvedValue(null);
  vi.mocked(getDecisionDocument).mockResolvedValue(doc);
});

describe("künyeden doğrulanmış karar", () => {
  it("tam künyeyi ve belgeyi eşleştirir, bozuk önbelleği yeniler", async () => {
    vi.mocked(readDecisionCache).mockResolvedValue({ ...doc, text: "başka belge" });
    expect(await lookupDecision(citation)).toEqual({ status: "found", decision: row, document: doc });
    expect(writeDecisionCache).toHaveBeenCalledWith(row.documentId, doc);
  });

  it("yanlış numaralı kayıt veya daire için belgeyi açmaz", async () => {
    vi.mocked(searchByDecisionNumbers).mockResolvedValue({ total: 2, decisions: [
      { ...row, esasNo: "2022/94821" }, { ...row, documentId: "22222", chamber: "1. Hukuk Dairesi" },
    ] });
    expect(await lookupDecision(citation)).toEqual({ status: "not_found" });
    expect(getDecisionDocument).not.toHaveBeenCalled();
  });

  it("farklı sayfalardaki aynı künyeleri ayırt eder", async () => {
    const second = { ...row, documentId: "20000" };
    vi.mocked(searchByDecisionNumbers)
      .mockResolvedValueOnce({ total: 2, decisions: [row] })
      .mockResolvedValueOnce({ total: 2, decisions: [second] });
    expect(await lookupDecision(citation)).toEqual({ status: "ambiguous", candidates: [row, second] });
    expect(getDecisionDocument).not.toHaveBeenCalled();
  });

  it("eksik veya tekrarlayan sayfayı tek eşleşme kabul etmez", async () => {
    vi.mocked(searchByDecisionNumbers).mockResolvedValue({ total: 2, decisions: [row] });
    await expect(lookupDecision(citation)).rejects.toThrow("tamamı");
    expect(getDecisionDocument).not.toHaveBeenCalled();
  });

  it("künyeye uymayan metni döndürmez ve önbelleğe yazmaz", async () => {
    vi.mocked(getDecisionDocument).mockResolvedValue({ ...doc, text: "Yanlış karar ".repeat(80) });
    expect(await lookupDecision(citation)).toMatchObject({ status: "unverified", decision: row });
    expect(writeDecisionCache).not.toHaveBeenCalled();
  });
});
