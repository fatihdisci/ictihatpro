import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { clientAddress } from "@/lib/auth";
import { createMcpServer } from "@/lib/mcp";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version, MCP-Session-Id, Retry-After",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  Object.entries(CORS_HEADERS).forEach(([key, value]) => headers.set(key, value));
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const MAX_BODY_BYTES = 100_000;
const REQUEST_TIMEOUT_MS = 110_000;

function rpcError(status: number, code: number, message: string, headers?: HeadersInit): Response {
  return withCors(Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers }));
}

async function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function readBody(request: Request, signal: AbortSignal): Promise<string | null> {
  signal.throwIfAborted();
  const reader = request.body?.getReader();
  if (!reader) return "";
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size).toString("utf8");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function handle(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));
  // Oturumsuz sunucuda bağımsız SSE akışı veya silinecek oturum yoktur.
  if (request.method !== "POST") {
    return rpcError(405, -32000, "Bu sunucu yalnızca POST isteklerini destekler", { Allow: "POST, OPTIONS" });
  }

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException("İstek süresi doldu", "TimeoutError")), REQUEST_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  try {
    signal.throwIfAborted();
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_BODY_BYTES) return rpcError(413, -32000, "MCP isteği çok büyük");
    const limit = await rateLimit(`mcp:${clientAddress(request)}`, 60, 60 * 60 * 1000);
    if (!limit.allowed) {
      return rpcError(429, -32000, "Saatlik MCP istek sınırı doldu", { "Retry-After": String(limit.retryAfterSeconds) });
    }
    const accept = request.headers.get("accept") ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      return rpcError(406, -32000, "Accept application/json ve text/event-stream içermeli");
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return rpcError(415, -32000, "Content-Type application/json olmalı");
    }
    // Content-Length eksik veya yanıltıcı olsa da gerçek byte sayısı sınırlıdır.
    const body = await readBody(request, signal);
    if (body === null) return rpcError(413, -32000, "MCP isteği çok büyük");
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(body);
    } catch {
      return rpcError(400, -32700, "Geçersiz JSON");
    }
    if (Array.isArray(parsedBody)) return rpcError(400, -32600, "Toplu MCP istekleri desteklenmiyor");

    const server = createMcpServer();
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    try {
      await server.connect(transport);
      signal.throwIfAborted();
      return withCors(await untilAborted(transport.handleRequest(request, { parsedBody }), signal));
    } finally {
      await server.close();
    }
  } catch {
    if (request.signal.aborted) return rpcError(499, -32000, "İstemci isteği iptal etti");
    if (deadline.signal.aborted) return rpcError(504, -32000, "MCP isteğinin süresi doldu; sorguyu daraltarak yeniden deneyin");
    return rpcError(500, -32603, "MCP isteği işlenemedi; lütfen yeniden deneyin");
  } finally {
    clearTimeout(timer);
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
