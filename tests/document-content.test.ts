import { describe, expect, it } from "vitest";
import { decodeDocument } from "../lib/document-content";

describe("resmî belge çözümleme", () => {
  it("HTML dışındaki içerikleri ve mime parametrelerini doğru işler", async () => {
    const plain = "MADDE 1\nDeğer <oran> ve 2 < 3 koşulu.";
    expect(await decodeDocument(Buffer.from(plain).toString("base64"), "Text/Plain; charset=utf-8", "Madde"))
      .toEqual({ text: plain, mimeType: "text/plain" });
    expect((await decodeDocument(Buffer.from("<p>Madde metni</p><script>kötü içerik</script>").toString("base64"), "text/html", "Madde")).text)
      .toBe("Madde metni");
  });

  it.each([null, "", "!!!", "a", "a==", "abcd==", "abcd===", "Zh=="])("bozuk base64 verisini reddeder: %s", async (value) => {
    await expect(decodeDocument(value, "text/html", "Madde")).rejects.toThrow();
  });

  it.each([" ", "<html><body></body></html>", "<script>yalnızca betik</script>"])("çıkarılan metin boşsa başarı dönmez: %s", async (body) => {
    await expect(decodeDocument(Buffer.from(body).toString("base64"), "text/html", "Madde")).rejects.toThrow("metni çıkarılamadı");
  });

  it("boşluklu/padding içermeyen geçerli base64 metnini kabul eder", async () => {
    expect((await decodeDocument("SGV\nsbG8", "text/plain", "Madde")).text).toBe("Hello");
  });
});
