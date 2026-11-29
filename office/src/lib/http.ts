import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { ZodError, type z } from "zod";

import { DecisionError } from "@/orchestrator/decisions";

/** Envuelve un handler: errores de validación/dominio -> 400/404/409 en JSON. */
export async function handle(fn: () => Promise<unknown>): Promise<NextResponse> {
  try {
    const out = await fn();
    return out instanceof Response ? (out as NextResponse) : NextResponse.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof ZodError) return NextResponse.json({ error: "Datos no válidos", issues: e.issues }, { status: 400 });
    const msg = e instanceof Error ? e.message : String(e);
    // Fallos de infraestructura (base de datos caída, red): 503 para que balanceadores y n8n reintenten
    const code = (e as { code?: unknown })?.code;
    if (typeof code === "string" && (/^E[A-Z]+$/.test(code) || /^[0-9A-Z]{5}$/.test(code))) {
      console.error("[api] servicio de datos no disponible:", msg);
      return NextResponse.json({ error: "Servicio de datos no disponible temporalmente" }, { status: 503 });
    }
    if (e instanceof DecisionError) return NextResponse.json({ error: msg }, { status: /no encontrad/i.test(msg) ? 404 : 409 });
    const status = /no encontrad/i.test(msg) ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function body<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await req.json().catch(() => ({})));
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Webhooks entrantes: si WEBHOOK_SECRET está definido, se exige en la cabecera x-webhook-secret.
 * Si el panel está protegido (OFFICE_ADMIN_PASSWORD) pero falta WEBHOOK_SECRET, se rechazan:
 * mejor cerrado por defecto que una puerta abierta en producción.
 */
export function checkWebhook(req: Request): NextResponse | null {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    if (process.env.OFFICE_ADMIN_PASSWORD) {
      return NextResponse.json({ error: "Webhooks deshabilitados: define WEBHOOK_SECRET" }, { status: 503 });
    }
    return null; // desarrollo local sin protección
  }
  if (!safeEqual(req.headers.get("x-webhook-secret") ?? "", secret)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  return null;
}
