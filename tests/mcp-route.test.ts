import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { GET, POST, DELETE, OPTIONS } from "../app/api/mcp/route";
import { rateLimit } from "../lib/rate-limit";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

vi.mock("../lib/rate-limit", () => ({ rateLimit: vi.fn() }));
vi.mock("../lib/auth", () => ({ clientAddress: () => "127.0.0.1", isLoginConfigured: () => false }));

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("MCP_AUTH_TOKEN", undefined);
  vi.stubEnv("MCP_AUTH_TOKEN_SHA256", undefined);
  vi.mocked(rateLimit).mockReset().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("MCP HTTP uç noktası", () => {
  const token = "mcp-private-test-token-0123456789-abcdef";

  it("üretimde kişisel erişim tanımlanana kadar MCP'yi kapalı tutar", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const req = request({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect((await POST(req)).status).toBe(401);
    expect(req.bodyUsed).toBe(false);
  });

  it("sunucuda yalnızca özetini saklayarak kişisel anahtarı doğrular", async () => {
    const fingerprint = createHash("sha256").update(token).digest("hex");
    vi.stubEnv("MCP_AUTH_TOKEN_SHA256", fingerprint);
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect((await POST(request(ping, { Authorization: `Bearer ${fingerprint}` }))).status).toBe(401);
    expect((await POST(request(ping, { Authorization: `Bearer ${token}` }))).status).toBe(200);
    expect(rateLimit).toHaveBeenLastCalledWith("mcp:protocol:owner", 600, 3_600_000);
    vi.stubEnv("MCP_AUTH_TOKEN_SHA256", fingerprint + "\n");
    expect((await POST(request(ping, { Authorization: `Bearer ${token}` }))).status).toBe(401);
  });

  it.each<Record<string, string>>([
    {},
    { Authorization: "Basic dGVzdDp0ZXN0" },
    { Authorization: `Bearer ${token.slice(0, -1)}z` },
    { Authorization: `Bearer ${token}, Bearer ${token}` },
  ])("geçersiz kimlik bilgilerini gövdeyi okumadan ve kotadan düşmeden reddeder", async (headers) => {
    vi.stubEnv("MCP_AUTH_TOKEN", token);
    const req = request("bozuk JSON", headers);
    const response = await POST(req);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="ictihat-mcp"');
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).not.toContain(token);
    expect(JSON.parse(body)).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32000 } });
    expect(req.bodyUsed).toBe(false);
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it.each(["", "kisa", `${token}\n`, "geçersiz ".repeat(10)])("hatalı belirteç ayarı erişimi açmaz", async (configured) => {
    vi.stubEnv("MCP_AUTH_TOKEN", configured);
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { Authorization: `Bearer ${token}` }));
    expect(response.status).toBe(401);
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("Hermes başlığıyla oturum açma ve araç listeleme çalışır", async () => {
    vi.stubEnv("MCP_AUTH_TOKEN", token);
    const headers = { Authorization: `Bearer ${token}` };
    const initialized = await POST(request({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "hermes", version: "1" } },
    }, headers));
    expect(initialized.status).toBe(200);
    const listed = await POST(request({ jsonrpc: "2.0", id: 2, method: "tools/list" }, headers));
    expect(listed.status).toBe(200);
    expect((await listed.json()).result.tools).toContainEqual(expect.objectContaining({ name: "ictihat_kunye_ile_getir" }));
    expect(rateLimit).toHaveBeenCalledTimes(2);
  });

  it("ön kontrol açık kalır ve bağımsız SSE isteği kimlik doğrulamasından sonra reddedilir", async () => {
    vi.stubEnv("MCP_AUTH_TOKEN", token);
    const url = "http://localhost/api/mcp";
    const preflight = await OPTIONS(new Request(url, { method: "OPTIONS" }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect((await GET(new Request(url))).status).toBe(401);
    const authenticated = await GET(new Request(url, { headers: { Authorization: `bearer ${token}` } }));
    expect(authenticated.status).toBe(405);
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("süre aşımında bağlantıyı kapatıp 504 döndürür", async () => {
    vi.useFakeTimers();
    const close = vi.spyOn(McpServer.prototype, "close");
    vi.spyOn(WebStandardStreamableHTTPServerTransport.prototype, "handleRequest").mockImplementation(() => new Promise(() => {}));
    const pending = POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    await vi.advanceTimersByTimeAsync(110_001);
    expect((await pending).status).toBe(504);
    expect(close).toHaveBeenCalledOnce();
  });

  it("istemci iptalinde sunucuyu kapatır", async () => {
    const close = vi.spyOn(McpServer.prototype, "close");
    const controller = new AbortController();
    vi.spyOn(WebStandardStreamableHTTPServerTransport.prototype, "handleRequest").mockImplementation(() => {
      controller.abort();
      return new Promise(() => {});
    });
    const response = await POST(new Request(request({ jsonrpc: "2.0", id: 1, method: "ping" }), { signal: controller.signal }));
    expect(response.status).toBe(499);
    expect(close).toHaveBeenCalledOnce();
  });

  it("sürekli bekleyen istek gövdesini zaman aşımında iptal eder", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const req = new Request("http://localhost/api/mcp", {
      method: "POST", headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
      body, duplex: "half",
    } as RequestInit);
    const pending = POST(req);
    await vi.advanceTimersByTimeAsync(110_001);
    expect((await pending).status).toBe(504);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("initialize ve tools/list yanıtlarını oturumsuz döndürür ve sunucuları kapatır", async () => {
    const close = vi.spyOn(McpServer.prototype, "close");
    const initialized = await POST(request({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    }));
    expect(initialized.status).toBe(200);
    expect((await initialized.json()).result.serverInfo.name).toBe("ictihat-asistani");
    const listed = await POST(request({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    expect(listed.status).toBe(200);
    const { tools } = (await listed.json()).result;
    expect(tools).toHaveLength(8);
    expect(tools).toContainEqual(expect.objectContaining({ name: "ictihat_kunye_ile_getir" }));
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(listed.headers.get("mcp-session-id")).toBeNull();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("bildirimleri 202 ile kabul eder", async () => {
    const response = await POST(request({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(response.status).toBe(202);
  });

  it("GET/DELETE için açık SSE bağlantısı bırakmaz, OPTIONS CORS döndürür", async () => {
    for (const method of [GET, DELETE]) {
      const response = await method(new Request("http://localhost/api/mcp", { method: method === GET ? "GET" : "DELETE" }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
    }
    expect((await OPTIONS(new Request("http://localhost/api/mcp", { method: "OPTIONS" }))).status).toBe(204);
  });

  it.each<Record<string, string>>([{}, { "Content-Length": "1" }])("başlığa güvenmeden UTF-8 byte sınırını uygular: %j", async (headers) => {
    const response = await POST(request(JSON.stringify({ value: "ü".repeat(55_000) }), headers));
    expect(response.status).toBe(413);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["{", "[]", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', "null"])("bozuk/toplu istek takılmaz: %s", async (body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBeDefined();
  });

  it("kota yanıtında JSON-RPC, CORS ve Retry-After birlikte korunur", async () => {
    vi.mocked(rateLimit).mockResolvedValue({ allowed: false, retryAfterSeconds: 42 });
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("access-control-expose-headers")).toContain("Retry-After");
    expect((await response.json()).jsonrpc).toBe("2.0");
  });

  it("beklenmeyen iç hata ayrıntısını istemciye sızdırmaz", async () => {
    vi.mocked(rateLimit).mockRejectedValue(new Error("private-internal-value"));
    const response = await POST(request({ jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private-internal-value");
  });

  it("desteklenmeyen içerik türünü ve Accept başlığını reddeder", async () => {
    expect((await POST(request("{}", { "Content-Type": "text/plain" }))).status).toBe(415);
    expect((await POST(request("{}", { Accept: "application/json" }))).status).toBe(406);
  });
});
