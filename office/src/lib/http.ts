import { NextResponse } from "next/server";
import { ZodError, type z } from "zod";

import { DecisionError } from "@/orchestrator/decisions";

/** Envuelve un handler: errores de validación/dominio -> 400/404/409 en JSON. */
export async function handle(fn: () => Promise<unknown>): Promise<NextResponse> {
  try {
    const out = await fn();
    return out instanceof NextResponse ? out : NextResponse.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof ZodError) return NextResponse.json({ error: "Datos no válidos", issues: e.issues }, { status: 400 });
    if (e instanceof DecisionError) return NextResponse.json({ error: e.message }, { status: 409 });
    const msg = e instanceof Error ? e.message : String(e);
    const status = /no encontrad/i.test(msg) ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function body<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await req.json().catch(() => ({})));
}

/** Webhooks entrantes: si WEBHOOK_SECRET está definido, se exige en la cabecera x-webhook-secret. */
export function checkWebhook(req: Request): NextResponse | null {
  const secret = process.env.WEBHOOK_SECRET;
  if (secret && req.headers.get("x-webhook-secret") !== secret) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  return null;
}
