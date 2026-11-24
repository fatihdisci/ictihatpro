import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../lib/mcp";

const originalSecret = process.env.SESSION_SECRET;

describe("MCP sunucusu", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-that-is-longer-than-thirty-two-characters";
  });

  afterEach(() => {
    if (originalSecret == null) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSecret;
  });

  it("sekiz salt-okunur hukuk aracını protokol üzerinden listeler", async () => {
    const server = createMcpServer();
    const client = new Client({ name: "ictihat-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const listed = await client.listTools();

    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "ictihat_semantik_ara",
      "ictihat_ara",
      "ictihat_kunye_ile_getir",
      "ictihat_getir",
      "mevzuat_ara",
      "mevzuat_getir",
      "mevzuat_madde_listesi",
      "mevzuat_madde_getir",
    ]);
    expect(listed.tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(client.getInstructions()).toContain("kullanıcı araç adını yazmasa bile önce bu sunucunun aracını kullan");
    const semanticTool = listed.tools.find((tool) => tool.name === "ictihat_semantik_ara");
    expect(semanticTool?.title).toBe("Karar ve mevzuat araştır");
    expect(JSON.stringify(semanticTool?.inputSchema)).toContain("MEVZUAT");
    for (const name of ["ictihat_getir", "mevzuat_getir"]) {
      const schema = listed.tools.find((tool) => tool.name === name)?.inputSchema.properties?.sayfa as { maximum?: number };
      expect(schema.maximum).toBe(Number.MAX_SAFE_INTEGER);
    }
    const chamber = listed.tools.find((tool) => tool.name === "ictihat_ara")?.inputSchema.properties?.daire as { maxLength?: number };
    expect(chamber.maxLength).toBe(200);
    expect(client.getInstructions()).toContain("önce ictihat_kunye_ile_getir kullan");
    expect(client.getInstructions()).toContain("sourceToken yalnızca araçlar arası teknik bir belirteçtir");
    await client.close();
    await server.close();
  });
});
