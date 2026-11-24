import { describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/chat/route";
import { researchAndAnswer } from "../lib/research";

vi.mock("../lib/auth", () => ({
  isAuthorized: async () => true, assertTrustedOrigin: async () => true, clientAddress: () => "local",
}));
vi.mock("../lib/rate-limit", () => ({ rateLimit: async () => ({ allowed: true }) }));
vi.mock("../lib/research", () => ({
  RESEARCH_SOURCES: ["YARGITAY", "MEVZUAT"], researchAndAnswer: vi.fn(),
}));

const request = (body: string) => new Request("http://localhost/api/chat", { method: "POST", body });
describe("araştırma aktarımı", () => {
  it("uzunluk başlığı olmayan büyük gövdeyi reddeder", async () => {
    expect((await POST(request("ı".repeat(12_000)))).status).toBe(413);
    expect(researchAndAnswer).not.toHaveBeenCalled();
  });
  it("okuyucu vazgeçtiğinde sonraki araştırma adımlarını durdurur", async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(researchAndAnswer).mockImplementationOnce(async (_q, _p, current) => {
      signal = current;
      return new Promise((_resolve, reject) => current!.addEventListener("abort", () => reject(current!.reason), { once: true }));
    });
    const response = await POST(request(JSON.stringify({ question: "Örnek soru", model: "deepseek-v4-pro" })));
    await response.body!.cancel();
    expect(signal?.aborted).toBe(true);
  });
});
