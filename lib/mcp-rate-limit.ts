import { JSONRPCNotificationSchema, JSONRPCRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { verifySourceToken } from "./source-token";

const DEFAULT_QUOTA = { bucket: "default", limit: 60 } as const;
const RESEARCH_QUOTA = { bucket: "research", limit: 12 } as const;
const DOCUMENT_QUOTA = { bucket: "documents", limit: 240 } as const;
// Bağlantı kurma ve canlılık istekleri ucuzdur; araç kotasını tüketmemeleri için ayrı sayılır.
const PROTOCOL_QUOTA = { bucket: "protocol", limit: 600 } as const;
const PROTOCOL_METHODS = new Set(["initialize", "ping", "tools/list"]);

export function mcpQuotaForRequest(body: unknown) {
  const parsed = JSONRPCRequestSchema.safeParse(body);
  if (!parsed.success) {
    const notification = JSONRPCNotificationSchema.safeParse(body);
    return notification.success && notification.data.method.startsWith("notifications/") ? PROTOCOL_QUOTA : DEFAULT_QUOTA;
  }
  if (PROTOCOL_METHODS.has(parsed.data.method)) return PROTOCOL_QUOTA;
  if (parsed.data.method !== "tools/call") return DEFAULT_QUOTA;

  const params = parsed.data.params;
  if (params?.name === "ictihat_semantik_ara") return RESEARCH_QUOTA;

  let kind: "decision" | "legislation";
  if (params?.name === "ictihat_getir") kind = "decision";
  else if (params?.name === "mevzuat_getir") kind = "legislation";
  else return DEFAULT_QUOTA;

  const args = params.arguments as { sayfa?: unknown; sourceToken?: unknown } | undefined;
  const page = args?.sayfa;
  const token = args?.sourceToken;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1 || typeof token !== "string") {
    return DEFAULT_QUOTA;
  }

  try {
    // İlk belge istekleri ve geçersiz belirteçler genel kotayı kullanır.
    const payload = verifySourceToken(token, kind);
    if (payload && typeof payload === "object" && "pagination" in payload && payload.pagination) {
      return DOCUMENT_QUOTA;
    }
  } catch {
    // Araç, geçersiz belirteç için kendi yapılandırılmış hatasını döndürür.
  }
  return DEFAULT_QUOTA;
}
