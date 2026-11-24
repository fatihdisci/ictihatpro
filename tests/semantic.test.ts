import { afterEach, describe, expect, it, vi } from "vitest";
import { complete } from "../lib/deepseek";
import { cosineSimilarity, semanticRerank } from "../lib/semantic";

vi.mock("../lib/deepseek", () => ({ complete: vi.fn() }));

const originalOpenAIKey = process.env.OPENAI_API_KEY;
const originalDeepSeekKey = process.env.DEEPSEEK_API_KEY;

afterEach(() => {
  if (originalOpenAIKey == null) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = originalOpenAIKey;
  if (originalDeepSeekKey == null) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = originalDeepSeekKey;
  vi.unstubAllGlobals();
  vi.mocked(complete).mockReset();
});

describe("semantik karar sıralaması", () => {
  it("normalize edilmiş embedding vektörlerinin kosinüs yakınlığını hesaplar", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
  });

  it("OpenAI anahtarı varsa embedding ile yeniden sıralar", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { index: 2, embedding: [0.9, 0.1] },
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const ranked = await semanticRerank("muris muvazaası", [
      { id: "ilgisiz", text: "Kira uyuşmazlığı" },
      { id: "ilgili", text: "Miras bırakanın muvazaalı temliki" },
    ]);

    expect(ranked.provider).toBe("openai-embedding");
    expect(ranked.results[0].id).toBe("ilgili");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([[0, 0, 2], [0, undefined, 2], [0, 1, 3]])(
    "yanlış embedding dizinlerini reddeder: %j",
    async (...indices) => {
      process.env.OPENAI_API_KEY = "test-key";
      delete process.env.DEEPSEEK_API_KEY;
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: indices.map((index) => ({ index, embedding: [1, 0] })) }),
      }));
      await expect(semanticRerank("geçersiz dizin", [
        { id: "a", text: "Karar A" }, { id: "b", text: "Karar B" },
      ])).rejects.toThrow("geçersiz sonuç sırası");
    }
  );

  it("aynı aramanın iptali diğer istemciyi etkilemez", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    process.env.DEEPSEEK_API_KEY = "fallback-key";
    const first = new AbortController();
    const second = new AbortController();
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ index: 1, embedding: [1] }, { index: 0, embedding: [1] }] }),
      });
    vi.stubGlobal("fetch", fetchMock);
    const docs = [{ id: "a", text: "İşe iade kararı" }];
    const canceled = semanticRerank("eşzamanlı sorgu", docs, first.signal);
    const completed = semanticRerank("eşzamanlı sorgu", docs, second.signal);
    first.abort();

    await expect(canceled).rejects.toMatchObject({ name: "AbortError" });
    await expect(completed).resolves.toMatchObject({ results: [{ id: "a", score: 1 }] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(complete).not.toHaveBeenCalled();
  });

  it("OpenAI anahtarı yoksa mevcut DeepSeek bağlantısını yalnızca puanlayıcı olarak kullanır", async () => {
    vi.mocked(complete).mockResolvedValue({
      role: "assistant",
      tool_calls: [{
        id: "rank",
        type: "function",
        function: {
          name: "kararlari_anlamsal_sirala",
          arguments: JSON.stringify({ results: [{ id: "a", score: 22 }, { id: "b", score: 91 }] }),
        },
      }],
    });

    const ranked = await semanticRerank("işe iade", [
      { id: "a", text: "Kira bedelinin tespiti" },
      { id: "b", text: "Geçersiz fesih sonrası işe başlatma" },
    ]);

    expect(ranked.provider).toBe("deepseek-rerank");
    expect(ranked.results.map((item) => item.id)).toEqual(["b", "a"]);
  });

  it("Embedding servisi hata verirse aynı adayları otomatik olarak DeepSeek ile sıralar", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    process.env.DEEPSEEK_API_KEY = "deepseek-test-key";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => "geçici hata",
    }));
    vi.mocked(complete).mockResolvedValue({
      role: "assistant",
      tool_calls: [{
        id: "fallback-rank",
        type: "function",
        function: {
          name: "kararlari_anlamsal_sirala",
          arguments: JSON.stringify({ results: [{ id: "a", score: 31 }, { id: "b", score: 88 }] }),
        },
      }],
    });

    const ranked = await semanticRerank("işe iade", [
      { id: "a", text: "Kira tespiti" },
      { id: "b", text: "Feshin geçersizliği ve işe başlatma" },
    ]);

    expect(ranked.provider).toBe("deepseek-rerank");
    expect(ranked.results[0].id).toBe("b");
  });
});

describe("semantik sıralama model katmanı", () => {
  it("uzun belgelerde odağı ve hükmü korur, tekrar eden belge kimliğini reddeder", async () => {
    delete process.env.OPENAI_API_KEY;
    const text = "Künye. " + "ö".repeat(5000) + "Odak pasajı. " + "ö".repeat(5000) + "Hüküm.";
    vi.mocked(complete).mockResolvedValue({
      role: "assistant",
      tool_calls: [{
        id: "duplicate",
        type: "function",
        function: {
          name: "kararlari_anlamsal_sirala",
          arguments: JSON.stringify({ results: [{ id: "a", score: 80 }, { id: "a", score: 99 }] }),
        },
      }],
    });

    await expect(semanticRerank("odak ve hüküm", [{ id: "a", text }])).rejects.toThrow("geçersiz belge kimliği");
    const prompt = vi.mocked(complete).mock.calls[0]?.[0].messages[1].content;
    expect(prompt).toContain("Künye.");
    expect(prompt).toContain("Odak pasajı.");
    expect(prompt).toContain("Hüküm.");
  });

  it("DeepSeek yeniden sıralamasını ucuz katmanda çalıştırır", async () => {
    delete process.env.OPENAI_API_KEY;
    vi.mocked(complete).mockResolvedValue({
      role: "assistant",
      tool_calls: [
        {
          id: "1",
          type: "function",
          function: {
            name: "kararlari_anlamsal_sirala",
            arguments: JSON.stringify({ results: [{ id: "a", score: 80 }] }),
          },
        },
      ],
    });

    await semanticRerank(`katman-testi-${Math.random()}`, [{ id: "a", text: "karar metni" }]);

    expect(vi.mocked(complete).mock.calls.at(-1)?.[0].tier).toBe("fast");
  });
});
