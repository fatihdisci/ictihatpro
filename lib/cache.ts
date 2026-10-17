import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { createHash, randomUUID } from "crypto";
import { kvEnabled, kvGetJson, kvSetJson } from "./kv";

type CachedDocument = { text: string; mimeType: string };
type CacheRecord = { cachedAt: number; value: CachedDocument };

const directory = process.env.CACHE_DIR ?? path.join(os.tmpdir(), "ictihat-asistani-cache");
const memory = new Map<string, CacheRecord>();
const MAX_MEMORY_ENTRIES = 80;

function cacheKey(namespace: string, documentId: string): string {
  return `${namespace}:${documentId}`;
}

function fileFor(namespace: string, documentId: string): string {
  const key = createHash("sha256").update(cacheKey(namespace, documentId)).digest("hex");
  return path.join(directory, `${key}.json`);
}

function remember(key: string, record: CacheRecord): void {
  memory.delete(key);
  memory.set(key, record);
  if (memory.size > MAX_MEMORY_ENTRIES) {
    const oldest = memory.keys().next().value as string | undefined;
    if (oldest) memory.delete(oldest);
  }
}

function valid(value: unknown, maxAgeMs: number): value is CacheRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as CacheRecord;
  const age = Date.now() - record.cachedAt;
  return Number.isFinite(record.cachedAt) && age >= 0 && age < maxAgeMs && usable(record.value);
}

function usable(value: unknown): value is CachedDocument {
  const record = value as CachedDocument | null;
  return Boolean(record && typeof record.text === "string" && record.text.trim() && typeof record.mimeType === "string" && record.mimeType.trim());
}

async function readDocument(namespace: string, documentId: string, maxAgeMs: number): Promise<CachedDocument | null> {
  const key = cacheKey(namespace, documentId);
  const warm = memory.get(key);
  if (warm && valid(warm, maxAgeMs)) return warm.value;
  memory.delete(key);

  // Sunucusuz ortamda dosya sistemi örnek başına ve geçicidir; paylaşılan KV
  // varsa asıl önbellek odur. Bedesten'in dar kotası altında bu katman
  // yeniden indirme sayısını doğrudan düşürür.
  if (kvEnabled()) {
    const shared = await kvGetJson<unknown>(key);
    if (valid(shared, maxAgeMs)) {
      remember(key, shared);
      return shared.value;
    }
  }

  try {
    // Zaman damgasız eski kayıtların yaşı bilinmez; yeniden indirilmelidir.
    const record: unknown = JSON.parse(await fs.readFile(fileFor(namespace, documentId), "utf8"));
    if (!valid(record, maxAgeMs)) return null;
    remember(key, record);
    return record.value;
  } catch {
    return null;
  }
}

async function writeDocument(
  namespace: string,
  documentId: string,
  value: CachedDocument,
  maxAgeMs: number
): Promise<void> {
  if (!usable(value)) return;
  const key = cacheKey(namespace, documentId);
  const record = { cachedAt: Date.now(), value };
  remember(key, record);
  if (kvEnabled()) await kvSetJson(key, record, maxAgeMs / 1000);
  const filename = fileFor(namespace, documentId);
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.writeFile(temporary, JSON.stringify(record), { encoding: "utf8", mode: 0o600 });
    await fs.rename(temporary, filename);
  } catch {
    // Salt-okunur veya kalıcı diski olmayan ortamlarda sıcak bellek önbelleği devam eder.
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

// Kararlar yayımlandıktan sonra değişmez; mevzuat metni değişebildiği için
// çok daha kısa tutulur. Madde metni de mevzuatla aynı ömre tabidir.
const DECISION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LEGISLATION_TTL_MS = 24 * 60 * 60 * 1000;

export function readDecisionCache(documentId: string): Promise<CachedDocument | null> {
  return readDocument("decision", documentId, DECISION_TTL_MS);
}

export function writeDecisionCache(documentId: string, value: CachedDocument): Promise<void> {
  return writeDocument("decision", documentId, value, DECISION_TTL_MS);
}

export function readLegislationCache(legislationId: string): Promise<CachedDocument | null> {
  return readDocument("legislation", legislationId, LEGISLATION_TTL_MS);
}

export function writeLegislationCache(legislationId: string, value: CachedDocument): Promise<void> {
  return writeDocument("legislation", legislationId, value, LEGISLATION_TTL_MS);
}

export function readArticleCache(articleId: string): Promise<CachedDocument | null> {
  return readDocument("article", articleId, LEGISLATION_TTL_MS);
}

export function writeArticleCache(articleId: string, value: CachedDocument): Promise<void> {
  return writeDocument("article", articleId, value, LEGISLATION_TTL_MS);
}
