import { z } from "zod";
import { assertTrustedOrigin, clientAddress, isAuthorized } from "@/lib/auth";
import { readBoundedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit";
import { RESEARCH_SOURCES, researchAndAnswer } from "@/lib/research";
import { isBedestenRateLimitError } from "@/lib/bedesten-http";
import { isSupportedModel } from "@/lib/models";

export const runtime = "nodejs";
export const maxDuration = 300;

const requestSchema = z
  .object({
    question: z.string().trim().min(5).max(6000),
    sources: z.array(z.enum(RESEARCH_SOURCES)).min(1).max(RESEARCH_SOURCES.length).default([...RESEARCH_SOURCES]),
    model: z.string().refine(isSupportedModel, "Desteklenmeyen model"),
  })
  .strict();

export async function POST(request: Request) {
  if (!(await assertTrustedOrigin(request))) {
    return Response.json({ error: "Geçersiz istek kaynağı" }, { status: 403 });
  }
  if (!(await isAuthorized())) {
    return Response.json({ error: "Oturum gerekli" }, { status: 401 });
  }
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > 20_000) {
    return Response.json({ error: "İstek çok büyük" }, { status: 413 });
  }
  const limit = await rateLimit(`chat:${clientAddress(request)}`, 20, 60 * 60 * 1000);
  if (!limit.allowed) {
    return Response.json(
      { error: "Saatlik araştırma sınırı doldu" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    );
  }

  let question: string;
  let sources: z.infer<typeof requestSchema>["sources"];
  let model: string;
  try {
    const raw = await readBoundedBody(request, 20_000);
    if (raw === null) return Response.json({ error: "İstek çok büyük" }, { status: 413 });
    const body = requestSchema.parse(JSON.parse(raw));
    question = body.question;
    sources = body.sources;
    model = body.model;
  } catch (error) {
    const field = error instanceof z.ZodError ? error.issues[0]?.path[0] : null;
    const message = field === "question" ? "Soru 5–6000 karakter arasında olmalı" :
      field === "model" ? "Geçersiz model seçimi" : field === "sources" ? "Geçersiz kaynak seçimi" : "Geçersiz istek";
    return Response.json({ error: message }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const cancellation = new AbortController();
  const signal = AbortSignal.any([request.signal, cancellation.signal]);
  const stream = new ReadableStream<Uint8Array>({
    cancel() { cancellation.abort(); },
    async start(controller) {
      const send = (event: unknown) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        // Kaynaklar sunucuda doğrulandıktan sonra seçilen modelden kaynakla
        // sınırlı hukukî sentez alınır. "sources" kipi yalnızca MCP gibi
        // ham kaynak isteyen çağrılar içindir; burada kullanılması OpenAI
        // tamamlanma çağrısını ve kullanıcıya görünen analizi atlıyordu.
        const answer = await researchAndAnswer(question, send, signal, sources, "analysis", model);
        send({ type: "answer", answer });
        send({ type: "done" });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Bilinmeyen hata";
        send({
          type: "error",
          message,
          code: isBedestenRateLimitError(error) ? "rate_limit_exceeded" : "research_failed",
          retryAfterSeconds: isBedestenRateLimitError(error) ? error.retryAfterSeconds : undefined,
        });
      } finally {
        if (!cancellation.signal.aborted) controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
