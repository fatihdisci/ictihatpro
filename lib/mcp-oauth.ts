import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { clientAddress, isLoginConfigured, verifyPassword } from "@/lib/auth";
import { kvEnabled, kvGetJson, kvIncrementWindow, kvSetOnce, kvTakeJson } from "@/lib/kv";
import { readBoundedBody } from "@/lib/request-body";

const PRODUCTION = "https://ictihatpro.vercel.app";
const CLIENT = "https://chatgpt.com/oauth/client.json";
const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const SCOPE = "ictihat:read";
const ACCESS = 3600;
const SESSION = 30 * 86400;
const CODE = 300;
const TX = 600;
const URLSAFE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Pragma": "no-cache" };

const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const eq = (a: string, b: string) => {
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x,y);
};
const key = (kind: string, handle: string) => `mcp:oauth:v1:${kind}:${digest(handle)}`;

export const issuer = () => process.env.NODE_ENV === "production" ? PRODUCTION : (process.env.MCP_OAUTH_TEST_ORIGIN ?? PRODUCTION);
export const resource = () => `${issuer()}/api/mcp`;
const metaUrl = () => `${issuer()}/.well-known/oauth-protected-resource/api/mcp`;
export const oauthReady = () =>
  process.env.MCP_OAUTH_DISABLED !== "1" && isLoginConfigured() && kvEnabled();

export function mcpChallenge() {
  return oauthReady() ? `Bearer realm="ictihat-mcp", resource_metadata="${metaUrl()}", scope="${SCOPE}"` : 'Bearer realm="ictihat-mcp"';
}

const json = (body: object, status = 200) => Response.json(body, { status, headers: NO_STORE });
const fail = (error: string, status = 400) => json({ error }, status);

export function metadata(kind: "authorization" | "resource") {
  if (!oauthReady()) return fail("temporarily_unavailable", 503);
  return kind === "resource"
    ? json({ resource: resource(), authorization_servers: [issuer()], scopes_supported: [SCOPE], bearer_methods_supported: ["header"] })
    : json({
      issuer: issuer(), authorization_endpoint: `${issuer()}/oauth/authorize`,
      token_endpoint: `${issuer()}/oauth/token`, client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true, code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"], grant_types_supported: ["authorization_code", "refresh_token"],
      response_types_supported: ["code"], scopes_supported: [SCOPE],
    });
}

type RequestGrant = { client: string; redirect: string; aud: string; state: string; challenge: string; scope: string };
type StoredGrant = Omit<RequestGrant, "state"> & { expires: number };
type Refresh = Pick<StoredGrant, "client" | "aud" | "scope" | "expires">;
type AccessClaims = Refresh & { iss: string; sub: string };
function checked(params: URLSearchParams): RequestGrant | null {
  for (const k of ["client_id","redirect_uri","response_type","resource","state","code_challenge","code_challenge_method","scope"]) {
    if (params.getAll(k).length > 1) return null;
  }
  const client = params.get("client_id"), redirect = params.get("redirect_uri");
  const aud = params.get("resource"), state = params.get("state"), challenge = params.get("code_challenge");
  const scope = params.get("scope") ?? SCOPE;
  if (client !== CLIENT || redirect !== CALLBACK || aud !== resource() || !state || state.length > 512 ||
      !challenge || !URLSAFE.test(challenge) || scope !== SCOPE || params.get("response_type") !== "code" ||
      params.get("code_challenge_method") !== "S256") return null;
  return { client, redirect, aud, state, challenge, scope };
}

const COOKIE = "ictihat_oauth_tx";
const cookie = (value: string, duration: number) => `${COOKIE}=${value}; Max-Age=${duration}; Path=/oauth/authorize; HttpOnly; SameSite=Lax${issuer().startsWith("https:") ? "; Secure" : ""}`;
const readCookie = (r: Request) => r.headers.get("cookie")?.match(/(?:^|;\s*)ictihat_oauth_tx=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];

function signIn(value: string, status = 200, message = "") {
  const body = `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>İçtihatPro · ChatGPT bağlantısı</title>
<main style="max-width:42rem;margin:12vh auto;padding:1.3rem;font:1rem/1.55 system-ui">
<h1>İçtihatPro’yu ChatGPT’ye bağla</h1>
<p>Bu izin ChatGPT’nin İçtihatPro’da karar ve mevzuat arayıp okumasını sağlar.</p>
${message ? `<p role="alert">${message}</p>` : ""}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="transaction" value="${value}">
<label for="password">İçtihatPro site parolası</label><br>
<input id="password" name="password" type="password" autocomplete="current-password" maxlength="512" required>
<button type="submit">Giriş yap ve izin ver</button>
<button type="submit" name="deny" value="1" formnovalidate>Vazgeç</button>
</form></main></html>`;
  // no-referrer, form POST'unda Origin değerini null yapabilir.
  const headers = new Headers({
    ...NO_STORE,
    "Content-Type": "text/html; charset=utf-8",
    "Referrer-Policy": "strict-origin",
  });
  if (status === 200) headers.set("Set-Cookie", cookie(value, TX));
  return new Response(body, { status, headers });
}

async function throttle(request: Request, kind: string, limit: number, ttl: number, ownerWide = false) {
  const address = ownerWide ? "all" : digest(clientAddress(request).slice(0, 256));
  const count = await kvIncrementWindow(`mcp:oauth:rl:${kind}:${address}:${Math.floor(now()/ttl)}`, ttl+5);
  return count !== null && count <= limit;
}

// Tek sabit adres, yönlendirme yok: istemcinin ilettiği URL hiçbir zaman çekilmez.
async function confirmedClientDocument(): Promise<boolean> {
  try {
    const res = await fetch(CLIENT, { redirect: "error", signal: AbortSignal.timeout(4000), next: { revalidate: 3600 } });
    if (!res.ok) return false;
    const raw = await readBoundedBody(res, 12_000, AbortSignal.timeout(4000));
    if (!raw) return false;
    const d = JSON.parse(raw);
    return d.client_id === CLIENT && Array.isArray(d.redirect_uris) && d.redirect_uris.includes(CALLBACK) &&
      (d.token_endpoint_auth_method === "none" || (Array.isArray(d.token_endpoint_auth_methods_supported) &&
        d.token_endpoint_auth_methods_supported.includes("none")));
  } catch { return false; }
}

export async function authorizeGet(request: Request) {
  if (!oauthReady()) return fail("temporarily_unavailable", 503);
  const grant = checked(new URL(request.url).searchParams);
  if (!grant) return fail("invalid_request");
  if (!(await throttle(request, "start", 20, 600))) return fail("temporarily_unavailable", 429);
  if (!(await confirmedClientDocument())) return fail("temporarily_unavailable", 503);
  const tx = random();
  if (!(await kvSetOnce(key("tx", tx), grant, TX))) return fail("temporarily_unavailable", 503);
  return signIn(tx);
}

async function form(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return null;
  try {
    const raw = await readBoundedBody(request, 8192, AbortSignal.any([request.signal, AbortSignal.timeout(5000)]));
    if (raw === null) return null;
    const body = new URLSearchParams(raw);
    for (const k of body.keys()) if (body.getAll(k).length !== 1) return null;
    return body;
  } catch { return null; }
}

function callback(grant: RequestGrant, result: { code: string } | { error: string }) {
  const url = new URL(grant.redirect);
  for (const [k, v] of Object.entries({ ...result, state: grant.state, iss: issuer() })) url.searchParams.set(k, v);
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: url.href, "Set-Cookie": cookie("", 0) } });
}

export async function authorizePost(request: Request) {
  if (!oauthReady()) return fail("temporarily_unavailable", 503);
  if (request.headers.get("origin") !== issuer()) return fail("invalid_request", 403);
  const body = await form(request);
  const tx = body?.get("transaction");
  if (!body || !tx || !URLSAFE.test(tx) || readCookie(request) !== tx) return fail("invalid_request");
  const grant = await kvGetJson<RequestGrant>(key("tx", tx));
  if (!grant || grant.client !== CLIENT || grant.aud !== resource() || grant.redirect !== CALLBACK) return fail("invalid_request");
  if (body.get("deny") === "1") {
    await kvTakeJson(key("tx", tx));
    return callback(grant, { error: "access_denied" });
  }
  const password = body.get("password");
  if (!password || password.length > 512) return fail("invalid_request");
  if (!(await throttle(request, "login", 8, 900)) || !(await throttle(request, "owner-login", 40, 900, true))) {
    return signIn(tx, 429, "Çok fazla deneme yapıldı. Biraz bekleyip tekrar dene.");
  }
  if (!verifyPassword(password)) {
    await new Promise(resolve => setTimeout(resolve, 450));
    return signIn(tx, 401, "Parola doğru değil.");
  }
  if (!(await kvTakeJson<RequestGrant>(key("tx", tx)))) return callback(grant, { error: "server_error" });
  const code = random();
  const { client, redirect, aud, challenge, scope } = grant;
  if (!(await kvSetOnce(key("code", code), { client, redirect, aud, challenge, scope, expires: now()+CODE }, CODE))) {
    return callback(grant, { error: "server_error" });
  }
  return callback(grant, { code });
}

function signature(raw: string) {
  return createHmac("sha256", process.env.SESSION_SECRET!).update("ictihat:oauth:v1:access:" + raw).digest("base64url");
}
export function isOAuthMcpToken(token: string): boolean {
  if (!oauthReady() || !token.startsWith("io1.") || token.length > 1024) return false;
  const [v, raw, sig, extra] = token.split(".");
  if (v !== "io1" || !raw || !sig || extra !== undefined || !URLSAFE.test(sig) || !eq(sig, signature(raw))) return false;
  try {
    const a: AccessClaims = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    return a.iss === issuer() && a.aud === resource() && a.sub === "owner" &&
      a.client === CLIENT && a.scope === SCOPE && Number.isSafeInteger(a.expires) && a.expires > now();
  } catch { return false; }
}

async function issue(grant: Refresh) {
  const expiresIn = Math.min(ACCESS,grant.expires-now());
  if (expiresIn < 1) return fail("invalid_grant");
  const payload: AccessClaims = { ...grant, iss: issuer(), sub: "owner", expires: now()+expiresIn };
  const pepper = random().slice(0, 16);
  const raw = Buffer.from(JSON.stringify({ ...payload, jti: pepper })).toString("base64url");
  const refresh = random();
  if (!(await kvSetOnce(key("refresh", refresh), grant, grant.expires-now()))) return fail("temporarily_unavailable", 503);
  return json({ access_token: `io1.${raw}.${signature(raw)}`, token_type: "Bearer", expires_in: expiresIn,
                scope: SCOPE, refresh_token: refresh });
}

export async function exchange(request: Request) {
  if (!oauthReady()) return fail("temporarily_unavailable", 503);
  if (!(await throttle(request, "exchange", 240, 300))) return fail("temporarily_unavailable", 429);
  const body = await form(request);
  if (!body) return fail("invalid_request");
  if (request.headers.has("authorization") || body.has("client_secret") || body.has("client_assertion") || body.get("client_id") !== CLIENT) {
    return fail("invalid_client", 401);
  }
  const grantType = body.get("grant_type");
  const aud = body.get("resource");
  // RFC 8707: first exchange has an exact resource; refresh can inherit it.
  if (aud !== resource() && !(grantType === "refresh_token" && aud === null)) return fail("invalid_target");
  if (grantType === "authorization_code") {
    const code = body.get("code"), verifier = body.get("code_verifier");
    if (!code || !URLSAFE.test(code) || !verifier || !VERIFIER.test(verifier) || body.get("redirect_uri") !== CALLBACK) return fail("invalid_grant");
    const k = key("code", code);
    const g = await kvGetJson<StoredGrant>(k);
    if (!g || g.expires <= now() || g.client !== CLIENT || g.redirect !== CALLBACK ||
        g.aud !== aud || g.scope !== SCOPE || !eq(digest(verifier), g.challenge)) return fail("invalid_grant");
    if (!(await kvTakeJson<StoredGrant>(k))) return fail("invalid_grant");
    return issue({ client: g.client, aud: g.aud, scope: g.scope, expires: now()+SESSION });
  }
  if (grantType === "refresh_token") {
    const refresh = body.get("refresh_token");
    if (!refresh || !URLSAFE.test(refresh) || (body.has("scope") && body.get("scope") !== SCOPE)) return fail("invalid_grant");
    const g = await kvTakeJson<Refresh>(key("refresh", refresh));
    if (!g || g.client !== CLIENT || g.aud !== resource() || g.scope !== SCOPE || g.expires <= now()) return fail("invalid_grant");
    return issue(g);
  }
  return fail("unsupported_grant_type");
}
