import { NextResponse } from "next/server";
import { ZodError, type z } from "zod";


/** Envuelve un handler: errores de validación/dominio -> 400/404/409 en JSON. */
export async function handle(fn: () => Promise<unknown>): Promise<NextResponse> {
  try {
    const out = await fn();
    return out instanceof Response ? (out as NextResponse) : NextResponse.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof ZodError) return NextResponse.json({ error: "Datos no válidos", issues: e.issues }, { status: 400 });
    const msg = e instanceof Error ? e.message : String(e);
    // Errores de plataforma (sesión, permisos, plan) con su código HTTP
    if (e instanceof Error && e.name === "PlatformError") return NextResponse.json({ error: msg }, { status: (e as { status?: number }).status ?? 400 });
    if (e instanceof Error && e.name === "NotConnectedError") return NextResponse.json({ error: msg }, { status: 409 });
    // Fallos de infraestructura (base de datos caída, red): 503 para que balanceadores y n8n reintenten
    const code = (e as { code?: unknown })?.code;
    if (typeof code === "string" && (/^E[A-Z]+$/.test(code) || /^[0-9A-Z]{5}$/.test(code))) {
      console.error("[api] servicio de datos no disponible:", msg);
      return NextResponse.json({ error: "Servicio de datos no disponible temporalmente" }, { status: 503 });
    }
    if (e instanceof Error && e.name === "DecisionError") return NextResponse.json({ error: msg }, { status: /no encontrad/i.test(msg) ? 404 : 409 });
    const status = /no encontrad/i.test(msg) ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function body<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await req.json().catch(() => ({})));
}
