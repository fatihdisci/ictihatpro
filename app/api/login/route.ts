import { z } from "zod";
import {
  assertTrustedOrigin,
  clearSessionCookie,
  clientAddress,
  isAuthorized,
  isLoginConfigured,
  setSessionCookie,
  verifyPassword,
} from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { MODEL_OPTIONS, defaultModel } from "@/lib/models";
import { readBoundedBody } from "@/lib/request-body";

export const runtime = "nodejs";

const loginSchema = z.object({ password: z.string().min(1).max(512) }).strict();

export async function GET() {
  return Response.json(
    {
      authenticated: await isAuthorized(),
      configured: isLoginConfigured(),
      model: defaultModel(),
      models: MODEL_OPTIONS.filter((model) => model.provider !== "openai" || Boolean(process.env.OPENAI_API_KEY)),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  if (!(await assertTrustedOrigin(request))) {
    return Response.json({ error: "Geçersiz istek kaynağı" }, { status: 403 });
  }
  if (!isLoginConfigured()) {
    return Response.json({ error: "Oturum yapılandırması eksik" }, { status: 503 });
  }
  const address = clientAddress(request);
  const limit = await rateLimit(`login:${address}`, 8, 15 * 60 * 1000);
  if (!limit.allowed) {
    return Response.json(
      { error: "Çok fazla giriş denemesi" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    );
  }

  let password: string;
  try {
    const raw = await readBoundedBody(request, 4096, AbortSignal.any([request.signal, AbortSignal.timeout(5000)]));
    if (raw === null) return Response.json({ error: "Giriş isteği çok büyük" }, { status: 413 });
    password = loginSchema.parse(JSON.parse(raw)).password;
  } catch {
    return Response.json({ error: "Geçersiz giriş" }, { status: 400 });
  }
  if (!verifyPassword(password)) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return Response.json({ error: "Parola hatalı" }, { status: 401 });
  }
  await setSessionCookie(request);
  return Response.json({ ok: true });
}

export async function DELETE(request: Request) {
  if (!(await assertTrustedOrigin(request))) {
    return Response.json({ error: "Geçersiz istek kaynağı" }, { status: 403 });
  }
  await clearSessionCookie(request);
  return Response.json({ ok: true });
}
