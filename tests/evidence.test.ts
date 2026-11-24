import { describe, expect, it } from "vitest";
import { paginateText, selectEvidence } from "../lib/evidence";

describe("paginateText", () => {
  it.each([0, -1, Number.NaN, Infinity, 0.5])("geçersiz sayfa boyutunda takılmaz: %s", (size) => {
    expect(() => paginateText("metin", size)).toThrow("Sayfa boyutu");
  });
  it("sınırdaki satır sonu sayfayı taşırmaz, Unicode karakter ikiye bölünmez", () => {
    expect(paginateText("12345\nson", 5)).toEqual(["12345", "\nson"]);
    expect(paginateText("1234📜son", 5)).toEqual(["1234", "📜son"]);
    expect(paginateText("📜a", 1)).toEqual(["📜", "a"]);
  });

  it("kısa metni tek sayfada bırakır", () => {
    expect(paginateText("kısa karar metni", 1000)).toEqual(["kısa karar metni"]);
  });

  it("sayfaları birleştirince orijinal metni eksiksiz verir", () => {
    const body = Array.from({ length: 400 }, (_, index) => `Satır ${index} hukukî gerekçe metni`).join("\n");
    const pages = paginateText(body, 500);

    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join("")).toBe(body);
  });

  it("mümkün olduğunca satır sonundan böler, cümle ortasından değil", () => {
    const body = Array.from({ length: 200 }, () => "a".repeat(40)).join("\n");
    const pages = paginateText(body, 400);

    // Son sayfa dışındaki her sayfa satır sonuyla bitmeli.
    for (const page of pages.slice(0, -1)) {
      expect(page.endsWith("\n")).toBe(true);
    }
  });

  it("satır sonu bulunamazsa sabit boyutta böler ve sonsuz döngüye girmez", () => {
    const body = "x".repeat(2500);
    const pages = paginateText(body, 1000);

    expect(pages.map((page) => page.length)).toEqual([1000, 1000, 500]);
    expect(pages.join("")).toBe(body);
  });
});

describe("selectEvidence", () => {
  it("dar bütçede karardan ilk, ilgili ve son bölümleri birlikte korur", () => {
    const body = "KÜNYE " + "a".repeat(62_000) + " görevli mahkeme " + "z".repeat(63_000) + " HÜKÜM";
    const result = selectEvidence(body, "Görevli mahkeme", 2500);
    expect(result.complete).toBe(false);
    expect(result.text.length).toBeLessThanOrEqual(2500);
    expect(result.text).toMatch(/^KÜNYE .*HÜKÜM$/s);
    expect(result.text.match(/görevli mahkeme/g)).toHaveLength(1);
    expect(result.text.split("\n\n--- [aynı belgenin başka bölümü] ---\n\n").every(part => body.includes(part))).toBe(true);
  });

  it("odak eşleşmesi yokken bütçeyi başa ve sona ayırır", () => {
    const body = "BAŞLIK " + "x".repeat(5000) + " SONUÇ";
    const result = selectEvidence(body, "kararda olmayan", 100);
    expect(result.text).toMatch(/^BAŞLIK .* SONUÇ$/s);
    expect(result.text).toHaveLength(100);
    expect(result.complete).toBe(false);
  });

  it("bütçeye sığan belgenin tamamını değiştirmeden verir", () => {
    expect(selectEvidence("Tam metin\n", "odak", 100)).toEqual({ text: "Tam metin\n", complete: true });
  });
});
