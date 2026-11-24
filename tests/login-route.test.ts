import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/login/route";

const { cookieGet, cookieSet } = vi.hoisted(() => ({ cookieGet: vi.fn(), cookieSet: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: cookieGet, set: cookieSet }),
}));
vi.mock("../lib/rate-limit", () => ({
  rateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }),
}));

const password = "bir-örnek-parola";
const request = (body: string) => new Request("https://example.invalid/api/login", { method: "POST", body });

beforeEach(() => {
  cookieGet.mockReset();
  cookieSet.mockReset();
  vi.stubEnv("APP_PASSWORD", password);
  vi.stubEnv("SESSION_SECRET", "long-random-configured-test-secret");
});
afterEach(() => vi.unstubAllEnvs());

describe("oturum API'si", () => {
  it("geçerli parolayla oturumu açar ve yeni çerezi tanır", async () => {
    expect((await POST(request(JSON.stringify({ password })))).status).toBe(200);
    const [name, value, attributes] = cookieSet.mock.calls[0];
    expect(attributes).toMatchObject({ httpOnly: true, secure: true, sameSite: "strict" });
    cookieGet.mockReturnValue({ name, value });
    expect(await (await GET()).json()).toMatchObject({ authenticated: true, configured: true });
  });

  it("oturum anahtarı bozuksa eski çerezle GET çağrısı hata vermez", async () => {
    vi.stubEnv("SESSION_SECRET", "kısa");
    cookieGet.mockReturnValue({ value: "123.random.signature" });
    expect(await (await GET()).json()).toMatchObject({ authenticated: false, configured: false });
    expect((await POST(request(JSON.stringify({ password })))).status).toBe(503);
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it("gövdeyi baytla sınırlar ve bozuk JSON'da sabit hata döner", async () => {
    const oversized = await POST(request(JSON.stringify({ password: "ğ".repeat(2100) })));
    expect(oversized.status).toBe(413);
    const broken = await POST(request('{"password":"gizli"'));
    expect(broken.status).toBe(400);
    expect(await broken.json()).toEqual({ error: "Geçersiz giriş" });
    expect(cookieSet).not.toHaveBeenCalled();
  });
});
