import { kvEnabled, kvIncrementWindow } from "./kv";

const DEFAULT_CAPACITY = 1;
const DEFAULT_REFILL_MS = 3500;
const DEFAULT_MAX_WAIT_MS = 8000;

function configuredNumber(name: string, fallback: number): number {
  if (!process.env[name]?.trim()) return fallback;
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

const legacyRefillMs = configuredNumber("BEDESTEN_MIN_GAP_MS", DEFAULT_REFILL_MS);
const CAPACITY = Math.max(1, Math.floor(configuredNumber("BEDESTEN_RATE_CAPACITY", DEFAULT_CAPACITY)));
const REFILL_MS = Math.max(50, configuredNumber("BEDESTEN_RATE_REFILL_S", legacyRefillMs / 1000) * 1000);
const MAX_WAIT_MS = Math.max(0, configuredNumber("BEDESTEN_RATE_MAX_WAIT_S", DEFAULT_MAX_WAIT_MS / 1000) * 1000);
// Ölçülen kota 30 saniyede 10 istek; paylaşılan pencere pay bırakarak 8'de
// tutulur, böylece kanarya ve eşzamanlı oturumlar için alan kalır.
const SHARED_LIMIT = Math.max(1, Math.floor(configuredNumber("BEDESTEN_SHARED_LIMIT", 8)));
const SHARED_WINDOW_MS = Math.max(1000, configuredNumber("BEDESTEN_SHARED_WINDOW_S", 30) * 1000);

const DEFAULT_HEADERS = {
  Accept: "application/json",
  "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
  AdaletApplicationName: "UyapMevzuat",
  "Content-Type": "application/json; charset=utf-8",
  Origin: "https://mevzuat.adalet.gov.tr",
  Referer: "https://mevzuat.adalet.gov.tr/",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-site",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
};

export class BedestenRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    const rounded = Math.max(1, Math.ceil(retryAfterSeconds));
    super(`Bedesten istek sınırına ulaşıldı. Yaklaşık ${rounded} saniye sonra yeniden deneyin.`);
    this.name = "BedestenRateLimitError";
    this.retryAfterSeconds = rounded;
  }
}

export function isBedestenRateLimitError(error: unknown): error is BedestenRateLimitError {
  return error instanceof BedestenRateLimitError;
}

let tokens = CAPACITY;
let lastRefillAt = Date.now();
let notBefore = 0;
let stateQueue: Promise<void> = Promise.resolve();
const inFlight = new Map<string, Promise<unknown>>();

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function inspectBucket(): Promise<number> {
  const previous = stateQueue;
  let release!: () => void;
  stateQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    const now = Date.now();
    if (now < notBefore) return notBefore - now;

    tokens = Math.min(CAPACITY, tokens + (now - lastRefillAt) / REFILL_MS);
    lastRefillAt = now;
    if (tokens >= 1) {
      tokens -= 1;
      return 0;
    }
    return Math.max(1, (1 - tokens) * REFILL_MS);
  } finally {
    release();
  }
}

/**
 * Yerel kova yalnızca bu süreçteki akışı düzler. Vercel'de aynı anda birden
 * çok lambda örneği çalıştığında Bedesten'e giden gerçek hız "örnek sayısı ×
 * yerel hız" olur ve ölçülen 10 istek/30 sn kotası aşılır. Upstash tanımlıysa
 * tüm örnekler aynı sabit pencereyi paylaşır; tanımlı değilse davranış
 * değişmez.
 */
async function acquireSharedSlot(deadline: number): Promise<void> {
  if (!kvEnabled()) return;
  while (true) {
    const now = Date.now();
    const window = Math.floor(now / SHARED_WINDOW_MS);
    const count = await kvIncrementWindow(
      `bedesten:quota:${window}`,
      Math.ceil(SHARED_WINDOW_MS / 1000) + 5
    );
    // KV'ye ulaşılamıyorsa istek engellenmez: yerel kova hâlâ devrededir.
    if (count === null || count <= SHARED_LIMIT) return;

    const resetAt = (window + 1) * SHARED_WINDOW_MS;
    if (resetAt > deadline) throw new BedestenRateLimitError((resetAt - Date.now()) / 1000);
    await wait(Math.max(0, resetAt - Date.now()));
  }
}

async function acquireToken(): Promise<void> {
  const deadline = Date.now() + MAX_WAIT_MS;
  while (true) {
    const waitMs = await inspectBucket();
    if (waitMs <= 0) break;
    if (waitMs > deadline - Date.now()) {
      throw new BedestenRateLimitError(waitMs / 1000);
    }
    await wait(waitMs);
  }
  await acquireSharedSlot(deadline);
}

function retryDelay(response: Response): number {
  const header = response.headers.get("retry-after");
  if (header) {
    const milliseconds = Number(header) * 1000;
    if (Number.isSafeInteger(milliseconds) && milliseconds >= 0) return Math.max(1000, milliseconds);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(1000, date - Date.now());
  }
  return 30_000;
}

function penalize(delayMs: number): void {
  const now = Date.now();
  notBefore = Math.max(notBefore, now + delayMs + 500);
  tokens = 0;
  lastRefillAt = now;
}

// Kamu servisine giden bağlantı ara sıra sıfırlanabiliyor veya geçici 5xx
// dönüyor. Bu hatalar tek seferlik olduğundan kısa beklemeyle yeniden denenir;
// zaman aşımı ve kota hatası yeniden denenmez.
const RETRY_DELAYS_MS = [400, 1200];
const RETRYABLE_STATUS = new Set([502, 503, 504]);
const TRANSIENT_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH",
  "ENETUNREACH", "ENETDOWN", "EAI_AGAIN", "ENOTFOUND", "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_CLOSED",
]);

export class BedestenUnavailableError extends Error {
  override name = "BedestenUnavailableError";
}

function causeCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
    const nested = (current as { errors?: unknown[] }).errors;
    current = Array.isArray(nested) && nested.length ? nested[0] : (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function isTransientNetworkError(error: unknown): boolean {
  if (isTimeout(error)) return false;
  const code = causeCode(error);
  if (code) return TRANSIENT_CODES.has(code);
  // undici bağlantı hatalarını nedeni belirsiz "fetch failed" TypeError'ı olarak verir.
  return error instanceof TypeError && error.message === "fetch failed";
}

function describeNetworkError(prefix: string, error: unknown): Error {
  if (isTimeout(error)) {
    return new BedestenUnavailableError(`${prefix} 30 saniye içinde yanıt vermedi. Kısa süre sonra yeniden deneyin.`, { cause: error });
  }
  const code = causeCode(error);
  return new BedestenUnavailableError(
    `${prefix} servisine bağlanılamadı${code ? ` (${code})` : ""}. Kısa süre sonra yeniden deneyin.`,
    { cause: error }
  );
}

async function send(options: { base: string; path: string; payload: unknown; errorPrefix: string }): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    if (attempt === 0) {
      await acquireToken();
    } else {
      await wait(RETRY_DELAYS_MS[attempt - 1]);
      await acquireToken();
    }
    let response: Response;
    try {
      response = await fetch(options.base + options.path, {
        method: "POST",
        headers: DEFAULT_HEADERS,
        body: JSON.stringify(options.payload),
        signal: AbortSignal.timeout(30_000),
        cache: "no-store",
      });
    } catch (error) {
      if (attempt < RETRY_DELAYS_MS.length && isTransientNetworkError(error)) continue;
      throw describeNetworkError(options.errorPrefix, error);
    }
    if (RETRYABLE_STATUS.has(response.status) && attempt < RETRY_DELAYS_MS.length) {
      void response.body?.cancel().catch(() => undefined);
      continue;
    }
    return response;
  }
}

async function execute<T>(options: {
  base: string;
  path: string;
  payload: unknown;
  errorPrefix: string;
}): Promise<T> {
  const response = await send(options);

  if (response.status === 429) {
    const delay = retryDelay(response);
    penalize(delay);
    void response.body?.cancel().catch(() => undefined);
    throw new BedestenRateLimitError((delay + 500) / 1000);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`${options.errorPrefix} HTTP ${response.status}`);
  }

  let body: { data?: T; metadata?: { FMTY?: string; FMU?: string; FMTE?: string } };
  try {
    body = (await response.json()) as typeof body;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${options.errorPrefix} geçersiz yanıt döndürdü`);
    throw describeNetworkError(options.errorPrefix, error);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(`${options.errorPrefix} geçersiz yanıt döndürdü`);
  }
  if (body.metadata?.FMTY && body.metadata.FMTY !== "SUCCESS") {
    throw new Error(body.metadata.FMU ?? body.metadata.FMTE ?? `${options.errorPrefix} işlem hatası`);
  }
  if (body.data == null) throw new Error(`${options.errorPrefix} boş veri döndürdü`);
  return body.data;
}

/**
 * Bedesten'in karar ve mevzuat uçları aynı IP kotasını paylaşır. Ölçülen sınır
 * 30 saniyede 10 istek olduğundan varsayılan akış patlamasız biçimde 3,5
 * saniyede bir istektir. Aynı istekler ayrıca tek ağ çağrısında birleştirilir.
 */
export async function postBedesten<T>(options: {
  base: string;
  path: string;
  payload: unknown;
  errorPrefix: string;
}): Promise<T> {
  const key = `${options.base}${options.path}:${JSON.stringify(options.payload)}`;
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const pending = execute<T>(options).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, pending);
  return pending;
}
