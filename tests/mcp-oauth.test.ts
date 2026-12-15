import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { authorizeGet, authorizePost, exchange, isOAuthMcpToken, mcpChallenge, metadata } from "../lib/mcp-oauth";
import { POST as callMcp } from "../app/api/mcp/route";

const mem = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../lib/kv", () => ({
  kvEnabled: () => process.env.MOCK_REDIS === "1",
  kvIncrementWindow: async () => 1,
  kvGetJson: async (key: string) => mem.get(key) ?? null,
  kvSetOnce: async (key: string, value: unknown) => {
    if (mem.has(key)) return false;
    mem.set(key, value); return true;
  },
  kvTakeJson: async (key: string) => {
    const v = mem.get(key); mem.delete(key); return v ?? null;
  },
}));
const origin = "https://ictihatpro.vercel.app";
const client = "https://chatgpt.com/oauth/client.json";
const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const resource = origin + "/api/mcp";
const verifier = "x".repeat(72);
const password = "fixture-password";
const params = { client_id: client, redirect_uri: redirect, resource, response_type: "code", state: "fixed-test",
  scope: "ictihat:read", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") };

beforeEach(() => {
  mem.clear();
  for (const [k, v] of Object.entries({ NODE_ENV: "production", MOCK_REDIS: "1",
    APP_PASSWORD: password, SESSION_SECRET: "fixture-secret".repeat(4) })) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ client_id: client, redirect_uris: [redirect], token_endpoint_auth_methods_supported: ["none"] })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const start = (overrides = {}) =>
  authorizeGet(new Request(origin + "/oauth/authorize?" + new URLSearchParams({ ...params, ...overrides })));
const form = (path: string, data: Record<string, string>, headers: Record<string,string> = {}) =>
  new Request(origin + path, { method: "POST", headers: { Origin: origin, ...headers }, body: new URLSearchParams(data) });

async function validCode() {
  const r = await start();
  expect(r.status).toBe(200);
  expect(r.headers.get("referrer-policy")).toBe("strict-origin");
  const cookie = r.headers.get("set-cookie")!.split(";")[0];
  const tx = cookie.split("=")[1];
  expect(await r.text()).toContain('autocomplete="current-password"');
  const result = await authorizePost(form("/oauth/authorize", { transaction: tx, password }, { Cookie: cookie }));
  expect(result.status).toBe(303);
  expect(result.headers.get("referrer-policy")).toBe("no-referrer");
  const u = new URL(result.headers.get("location")!);
  expect(u.origin + u.pathname).toBe(redirect);
  expect(u.searchParams.get("iss")).toBe(origin);
  expect(u.searchParams.get("state")).toBe(params.state);
  return u.searchParams.get("code")!;
}
const token = (code: string, overrides = {}) => exchange(form("/oauth/token", {
  grant_type: "authorization_code", client_id: client, redirect_uri: redirect,
  resource, code, code_verifier: verifier, ...overrides,
}));

describe("İçtihatPro kişisel OAuth bağlantısı", () => {
  it("keşif ve MCP challenge aynı kaynak ile issuer duyurur", async () => {
    expect(mcpChallenge()).toContain("resource_metadata=");
    expect(await metadata("resource").json()).toMatchObject({ resource, authorization_servers: [origin] });
    expect(await metadata("authorization").json()).toMatchObject({ issuer: origin, code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true });
  });
  it("doğru giriş, PKCE, bir kez kullanılan kod, MCP ve dönen refresh", async () => {
    const code = await validCode();
    expect((await token(code,{code_verifier:"z".repeat(72)})).status).toBe(400);
    const results = await Promise.all([token(code), token(code)]);
    expect(results.map(x => x.status).sort()).toEqual([200,400]);
    const t = await results.find(x => x.status === 200)!.json();
    expect(isOAuthMcpToken(t.access_token)).toBe(true);
    expect(isOAuthMcpToken(t.access_token.slice(0,-1) + (t.access_token.at(-1)==="x"?"y":"x"))).toBe(false);
    const request = new Request(resource, { method: "POST", headers: {
      Authorization: "Bearer " + t.access_token, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const result = await callMcp(request);
    expect(result.status).toBe(200);
    expect((await result.json()).result.tools).toHaveLength(8);
    const refresh = () => exchange(form("/oauth/token",{
      grant_type: "refresh_token", client_id:client, refresh_token:t.refresh_token,
    }));
    const refreshed = await (await refresh()).json();
    expect(refreshed.refresh_token).not.toBe(t.refresh_token);
    expect(isOAuthMcpToken(refreshed.access_token)).toBe(true);
    expect((await refresh()).status).toBe(400);
    vi.stubEnv("MCP_OAUTH_DISABLED","1");
    expect(isOAuthMcpToken(t.access_token)).toBe(false);
  });
  it("yanlış paroladan sonra aynı OAuth oturumuyla yeniden girişe izin verir", async () => {
    const r = await start();
    const cookie = r.headers.get("set-cookie")!.split(";")[0];
    const tx = cookie.split("=")[1];
    const retry = await authorizePost(form("/oauth/authorize", {
      transaction: tx, password: "wrong-password",
    }, { Cookie: cookie }));
    expect(retry.status).toBe(401);
    expect(retry.headers.get("referrer-policy")).toBe("strict-origin");
    expect(await retry.text()).toContain("Parola doğru değil.");

    const result = await authorizePost(form("/oauth/authorize", { transaction: tx, password }, { Cookie: cookie }));
    expect(result.status).toBe(303);
  });
  it("yanlış istemci, kaynak, dönüş adresi, PKCE ve CSRF'yi reddeder", async () => {
    for (const change of [{ client_id: "https://example.com/c.json" }, { resource: "https://example.com" },
      { redirect_uri: redirect + "?unexpected=1" }, { code_challenge_method: "plain" }, { state:"" }]) {
      expect((await start(change)).status).toBe(400);
    }
    const r = await start(), cookie = r.headers.get("set-cookie")!.split(";")[0];
    const tx = cookie.split("=")[1];
    expect((await authorizePost(form("/oauth/authorize",{ transaction: tx, password }))).status).toBe(400);
    expect((await authorizePost(form("/oauth/authorize",{ transaction: tx, password },{ Cookie:cookie, Origin:"https://example.com" }))).status).toBe(403);
    expect((await authorizePost(form("/oauth/authorize", { transaction: tx, password }, { Cookie: cookie, Origin: "null" }))).status).toBe(403);
  });
  it("kullanıcı vazgeçtiğinde kimlik doğrulama kodu üretmez", async () => {
    const r = await start(), cookie = r.headers.get("set-cookie")!.split(";")[0], tx = cookie.split("=")[1];
    const answer = await authorizePost(form("/oauth/authorize", { transaction: tx, deny:"1" }, { Cookie:cookie }));
    const u = new URL(answer.headers.get("location")!);
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(u.searchParams.get("iss")).toBe(origin);
    expect(u.searchParams.has("code")).toBe(false);
  });
  it("paylaşılan depolama olmadan OAuth kapalı kalır", async () => {
    vi.stubEnv("MOCK_REDIS","0");
    expect((await start()).status).toBe(503);
    expect(metadata("resource").status).toBe(503);
    expect(mcpChallenge()).not.toContain("resource_metadata");
  });
});
