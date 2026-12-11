import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpQuotaForRequest } from "../lib/mcp-rate-limit";
import { issueSourceToken } from "../lib/source-token";

const DEFAULT = { bucket: "default", limit: 60 };
const RESEARCH = { bucket: "research", limit: 12 };
const DOCUMENTS = { bucket: "documents", limit: 240 };
const pagination = { pageChars: 25_000, digest: "0".repeat(64) };

function call(name: string, args: Record<string, unknown> = {}) {
  return { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "test-session-secret-longer-than-32-characters");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("MCP istek kotası", () => {
  it("yalnızca pahalı semantik aramaya araştırma kotası uygular", () => {
    expect(mcpQuotaForRequest(call("ictihat_semantik_ara"))).toEqual(RESEARCH);
    expect(mcpQuotaForRequest(call("ictihat_ara"))).toEqual(DEFAULT);
    expect(mcpQuotaForRequest(call("ictihat_kunye_ile_getir"))).toEqual(DEFAULT);
  });

  it("bağlantı ve canlılık isteklerini araç kotasından ayrı sayar", () => {
    const PROTOCOL = { bucket: "protocol", limit: 600 };
    expect(mcpQuotaForRequest({ jsonrpc: "2.0", id: 2, method: "initialize" })).toEqual(PROTOCOL);
    expect(mcpQuotaForRequest({ jsonrpc: "2.0", id: 3, method: "tools/list" })).toEqual(PROTOCOL);
    expect(mcpQuotaForRequest({ jsonrpc: "2.0", id: 4, method: "ping" })).toEqual(PROTOCOL);
    expect(mcpQuotaForRequest({ jsonrpc: "2.0", method: "notifications/initialized" })).toEqual(PROTOCOL);
    expect(mcpQuotaForRequest({ jsonrpc: "2.0", id: 5, method: "resources/list" })).toEqual(DEFAULT);
    expect(mcpQuotaForRequest({ jsonrpc: "2.0", method: "tools/call" })).toEqual(DEFAULT);
  });

  it("iki tür imzalı devam belirtecine daha geniş belge kotası verir", () => {
    const decision = issueSourceToken("decision", { documentId: "10000", pagination });
    const legislation = issueSourceToken("legislation", { legislationId: "10001", pagination });
    expect(mcpQuotaForRequest(call("ictihat_getir", { sourceToken: decision, sayfa: 2 }))).toEqual(DOCUMENTS);
    expect(mcpQuotaForRequest(call("mevzuat_getir", { sourceToken: legislation, sayfa: 1 }))).toEqual(DOCUMENTS);
  });

  it("ilk sayfa için arama belirtecini, yanlış türü ve sayı olmayan sayfayı genel kotada tutar", () => {
    const signed = issueSourceToken("decision", { documentId: "10000", pagination });
    const search = issueSourceToken("decision", { documentId: "10000" });
    expect(mcpQuotaForRequest(call("ictihat_getir", { sourceToken: search, sayfa: 1 }))).toEqual(DEFAULT);
    expect(mcpQuotaForRequest(call("mevzuat_getir", { sourceToken: signed, sayfa: 1 }))).toEqual(DEFAULT);
    expect(mcpQuotaForRequest(call("ictihat_getir", { sourceToken: signed, sayfa: "2" }))).toEqual(DEFAULT);
    expect(mcpQuotaForRequest(call("ictihat_getir", { sourceToken: signed }))).toEqual(DEFAULT);
  });

  it("değiştirilmiş veya süresi dolmuş devam belirtecine geniş kota vermez", () => {
    vi.useFakeTimers();
    const signed = issueSourceToken("decision", { documentId: "10000", pagination }, 30);
    expect(mcpQuotaForRequest(call("ictihat_getir", { sourceToken: signed + "x", sayfa: 2 }))).toEqual(DEFAULT);
    vi.advanceTimersByTime(30_000);
    expect(mcpQuotaForRequest(call("ictihat_getir", { sourceToken: signed, sayfa: 2 }))).toEqual(DEFAULT);
  });

  it("tanımsız araç adını, toplu istekleri ve istemcinin kota etiketini kullanmaz", () => {
    expect(mcpQuotaForRequest(call("unknown", { bucket: "documents", limit: Infinity }))).toEqual(DEFAULT);
    expect(mcpQuotaForRequest([call("ictihat_semantik_ara")])).toEqual(DEFAULT);
    expect(mcpQuotaForRequest({ ...call("ictihat_semantik_ara"), id: null })).toEqual(DEFAULT);
  });
});
