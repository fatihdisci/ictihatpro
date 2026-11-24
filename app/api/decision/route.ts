import { z } from "zod";
import { assertTrustedOrigin, clientAddress, isAuthorized } from "@/lib/auth";
import { getDecisionDocument } from "@/lib/bedesten";
import { isBedestenRateLimitError } from "@/lib/bedesten-http";
import { readDecisionCache, writeDecisionCache } from "@/lib/cache";
import { lookupDecision, readVerifiedDecisionDocument } from "@/lib/decision-lookup";
import { readBoundedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 60;

const idSchema = z.string().regex(/^\d{4,20}$/);

async function checkAccess(request: Request) {
  if (!(await assertTrustedOrigin(request))) {
    return Response.json({ error: "Geçersiz istek kaynağı" }, { status: 403 });
  }
  if (!(await isAuthorized())) {
    return Response.json({ error: "Oturum gerekli" }, { status: 401 });
  }
  const limit = await rateLimit(`decision:${clientAddress(request)}`, 60, 60 * 60 * 1000);
  if (!limit.allowed) {
    return Response.json(
      { error: "Saatlik karar görüntüleme sınırı doldu" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    );
  }

  return null;
}

function upstreamError(error: unknown) {
  const message = error instanceof Error ? error.message : "Karar metni alınamadı";
  if (isBedestenRateLimitError(error)) {
    return Response.json(
      { error: message, retryAfterSeconds: error.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } }
    );
  }
  return Response.json({ error: message }, { status: 502 });
}

export async function GET(request: Request) {
  const denied = await checkAccess(request);
  if (denied) return denied;
  const query = new URL(request.url).searchParams;
  const parsed = idSchema.safeParse(query.get("id"));
  if (!parsed.success) {
    return Response.json({ error: "Geçersiz karar numarası" }, { status: 400 });
  }
  const documentId = parsed.data;

  try {
    if (query.has("esasNo") || query.has("kararNo")) {
      const schema = z.string().trim().min(1).max(50);
      const esas = schema.safeParse(query.get("esasNo"));
      const karar = schema.safeParse(query.get("kararNo"));
      if (!esas.success || !karar.success) {
        return Response.json({ error: "Künye doğrulaması için esas ve karar numarası gerekli." }, { status: 400 });
      }
      const verified = await readVerifiedDecisionDocument({ documentId, esasNo: esas.data, kararNo: karar.data });
      if (verified.status === "unverified") return Response.json({ error: verified.message }, { status: 422 });
      return Response.json({ documentId, ...verified.document }, { headers: { "Cache-Control": "private, max-age=3600" } });
    }
    let document = await readDecisionCache(documentId);
    if (!document) {
      document = await getDecisionDocument(documentId);
      await writeDecisionCache(documentId, document);
    }
    return Response.json(
      { documentId, mimeType: document.mimeType, text: document.text },
      { headers: { "Cache-Control": "private, max-age=3600" } }
    );
  } catch (error) {
    return upstreamError(error);
  }
}

const citationRequest = z.object({ citation: z.string().trim().min(1).max(1000) }).strict();
const lookupStatus = { found: 200, invalid: 400, not_found: 404, ambiguous: 409, unverified: 422 } as const;

export async function POST(request: Request) {
  const denied = await checkAccess(request);
  if (denied) return denied;
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Künye JSON olarak gönderilmeli" }, { status: 415 });
  }
  let citation: string;
  try {
    const body = await readBoundedBody(request, 8192);
    if (body === null) return Response.json({ error: "Künye isteği çok büyük" }, { status: 413 });
    citation = citationRequest.parse(JSON.parse(body)).citation;
  } catch {
    return Response.json({ error: "1–1000 karakterlik bir karar künyesi girin." }, { status: 400 });
  }
  try {
    const result = await lookupDecision(citation);
    return Response.json(result, { status: lookupStatus[result.status], headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return upstreamError(error);
  }
}
