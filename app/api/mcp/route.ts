import { createHash, timingSafeEqual } from "node:crypto";
import { readBoundedBody } from "@/lib/request-body";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { clientAddress } from "@/lib/auth";
import { isOAuthMcpToken, mcpChallenge, oauthReady } from "@/lib/mcp-oauth";
import { createMcpServer } from "@/lib/mcp";
import { mcpQuotaForRequest } from "@/lib/mcp-rate-limit";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version, MCP-Session-Id, Retry-After, WWW-Authenticate",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  Object.entries(CORS_HEADERS).forEach(([key, value]) => headers.set(key, value));
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const MAX_BODY_BYTES = 100_000;
const REQUEST_TIMEOUT_MS = 110_000;
const BEARER_TOKEN = /^[-A-Za-z0-9._~+/]{32,512}={0,2}$/;

function rpcError(status: number, code: number, message: string, headers?: HeadersInit): Response {
  return withCors(Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers }));
}

function isMcpAuthorized(request: Request): boolean {
  const expected = process.env.MCP_AUTH_TOKEN;
  const fingerprint = process.env.MCP_AUTH_TOKEN_SHA256;
  const credential = request.headers.get("authorization")?.match(/^Bearer +([^ ]+)$/i)?.[1];
  if (credential && isOAuthMcpToken(credential)) return true;
  if (expected === undefined && fingerprint === undefined) return !oauthReady() && process.env.NODE_ENV !== "production";
  if (!credential || !BEARER_TOKEN.test(credential)) return false;

  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (expected !== undefined) {
    if (expected !== expected.trim() || !BEARER_TOKEN.test(expected)) return false;
    return timingSafeEqual(digest(credential), digest(expected));
  }
  return typeof fingerprint === "string" && fingerprint.length === 64 && /^[0-9a-f]{64}$/i.test(fingerprint)
    && timingSafeEqual(digest(credential), Buffer.from(fingerprint, "hex"));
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

async function handle(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));
  if (!isMcpAuthorized(request)) {
    return rpcError(401, -32000, "MCP erişimi için geçerli bir Bearer belirteci gerekli", {
      "WWW-Authenticate": mcpChallenge(),
    });
  }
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
    const accept = request.headers.get("accept") ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      return rpcError(406, -32000, "Accept application/json ve text/event-stream içermeli");
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return rpcError(415, -32000, "Content-Type application/json olmalı");
    }
    // Content-Length eksik veya yanıltıcı olsa da gerçek byte sayısı sınırlıdır.
    const body = await readBoundedBody(request, MAX_BODY_BYTES, signal);
    if (body === null) return rpcError(413, -32000, "MCP isteği çok büyük");
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(body);
    } catch {
      return rpcError(400, -32700, "Geçersiz JSON");
    }
    if (Array.isArray(parsedBody)) return rpcError(400, -32600, "Toplu MCP istekleri desteklenmiyor");

    const { bucket, limit } = mcpQuotaForRequest(parsedBody);
    const actor = process.env.MCP_AUTH_TOKEN !== undefined || process.env.MCP_AUTH_TOKEN_SHA256 !== undefined || oauthReady()
      ? "owner" : clientAddress(request);
    const quota = await rateLimit(`mcp:${bucket}:${actor}`, limit, 60 * 60 * 1000);
    if (!quota.allowed) {
      return rpcError(429, -32000, "Bu işlem için saatlik MCP istek sınırı doldu", { "Retry-After": String(quota.retryAfterSeconds) });
    }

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
