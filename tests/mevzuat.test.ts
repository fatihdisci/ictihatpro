import { beforeEach, describe, expect, it, vi } from "vitest";
import { postBedesten } from "../lib/bedesten-http";
import { getArticleTree, searchLegislation } from "../lib/mevzuat";

vi.mock("../lib/bedesten-http", () => ({ postBedesten: vi.fn() }));
beforeEach(() => { vi.mocked(postBedesten).mockReset(); });

describe("mevzuat kaynak güvenilirliği", () => {
  it.each([
    ["https://mevzuat.adalet.gov.tr/mevzuat/1234", "https://mevzuat.adalet.gov.tr/mevzuat/1234"],
    ["/mevzuat/1234", "https://mevzuat.adalet.gov.tr/mevzuat/1234"],
    ["https://fakeadalet.gov.tr/mevzuat/1234", null],
    ["https://adalet.gov.tr.example.org/mevzuat/1234", null],
    ["https://user:pass@adalet.gov.tr/mevzuat/1234", null],
    ["javascript:alert(1)", null],
  ])("resmî kaynak adresini sınırlar: %s", async (url, expected) => {
    vi.mocked(postBedesten).mockResolvedValue({ total: 1, mevzuatList: [{ mevzuatId: "1234", mevzuatAdi: "Kanun", url }] });
    expect((await searchLegislation({ number: "1234" })).documents[0].url).toBe(expected);
  });

  it("eksik servis yanıtını sıfır sonuç olarak bildirmez", async () => {
    vi.mocked(postBedesten).mockResolvedValue({ total: 0 });
    await expect(searchLegislation({ number: "1234" })).rejects.toThrow("eksik sonuç");
    vi.mocked(postBedesten).mockResolvedValue({ total: 0, mevzuatList: [] });
    await expect(searchLegislation({ number: "1234" })).resolves.toEqual({ total: 0, documents: [] });
  });

  it("tarih aralığını ve eksik arama girdisini ağa çıkmadan reddeder", async () => {
    await expect(searchLegislation({})).rejects.toThrow("en az biri");
    await expect(searchLegislation({ number: "1234", startDate: "2024-02-31" })).rejects.toThrow("takvim");
    await expect(searchLegislation({ number: "1234", startDate: "2024-04-01", endDate: "2024-03-01" })).rejects.toThrow("sonra olamaz");
    expect(postBedesten).not.toHaveBeenCalled();
  });

  it("boş çocuk düğümlerini atlar, başlıkları madde saymaz ve üst yolu korur", async () => {
    vi.mocked(postBedesten).mockResolvedValue({ children: [null, { title: "KİTAP", maddeNo: null, children: [
      null, { maddeId: "m2", maddeNo: 2, title: "İkinci madde" }, { maddeId: "m1", maddeNo: 1, title: "İlk madde" },
    ] }] });
    const articles = await getArticleTree("1234");
    expect(articles.map((article) => article.articleNo)).toEqual([1, 2]);
    expect(articles[0].path).toEqual(["KİTAP"]);
  });
});
