import TurndownService from "turndown";
import { extractText } from "unpdf";

const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-" });
turndown.remove(["script", "style", "noscript"]);

/** Buffer.from tek başına hatalı base64 verisini sessizce kabul eder. */
export async function decodeDocument(content: unknown, rawMimeType: unknown, label: string) {
  if (typeof content !== "string" || !content.trim()) throw new Error(`${label} içeriği boş`);
  const encoded = content.replace(/\s/g, "");
  if (encoded.length % 4 === 1 || (encoded.includes("=") && encoded.length % 4 !== 0) || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error(`${label} içeriği geçerli base64 değil`);
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length === 0 || bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new Error(`${label} içeriği geçerli base64 değil`);
  }
  const mimeType = typeof rawMimeType === "string" ? rawMimeType.split(";")[0].trim().toLowerCase() : "";
  let text: string;
  if (mimeType === "text/html" || mimeType === "application/xhtml+xml") {
    text = turndown.turndown(bytes.toString("utf8")).trim();
  } else if (mimeType === "text/plain") {
    text = bytes.toString("utf8").trim();
  } else if (mimeType === "application/pdf") {
    const pdf = await extractText(new Uint8Array(bytes), { mergePages: true });
    text = (Array.isArray(pdf.text) ? pdf.text.join("\n\n") : pdf.text).trim();
  } else {
    throw new Error(`Desteklenmeyen ${label} biçimi: ${mimeType}`);
  }
  if (!text) throw new Error(`${label} metni çıkarılamadı`);
  return { text, mimeType };
}
