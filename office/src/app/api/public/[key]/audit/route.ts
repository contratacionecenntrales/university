import { NextResponse } from "next/server";

import { consentText, rateOk } from "@/lib/consent";
import { body, handle } from "@/lib/http";
import { InboundFormBody } from "@/lib/schemas";
import { getEngines } from "@/platform/engines";
import { workspaceUsable } from "@/platform/plans";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Formulario público de auditoría gratuita (/f/<clave> y páginas por sector y ciudad).
 * Sin sesión: lo protege la clave del formulario, un campo trampa, el tiempo mínimo de rellenado y un límite por IP.
 */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || req.headers.get("x-real-ip") || "local";
  const perIp = Number(process.env.PUBLIC_FORM_PER_IP_10MIN ?? 5);
  if (!rateOk(`ip:${ip}`, perIp, 600_000) || !rateOk(`key:${key}`, 300, 3_600_000)) {
    return NextResponse.json({ error: "Demasiadas solicitudes. Inténtalo más tarde." }, { status: 429, headers: { "Retry-After": "600" } });
  }
  const ws = await getPlatform().workspaceByPublicKey(key);
  if (!ws || ws.kind !== "live" || ws.suspended || !workspaceUsable(ws).ok) {
    return NextResponse.json({ error: "Formulario no disponible" }, { status: 404 });
  }
  return handle(async () => {
    const f = await body(req, InboundFormBody);
    // Bots: campo trampa relleno o enviado en menos de 2,5 s. Se responde igual para no darles pistas.
    if (f.hp || (f.elapsedMs !== undefined && f.elapsedMs < 2500)) return { ok: true };
    const engine = await getEngines().get(ws);
    await engine.captureInbound({
      company: f.company, contact: f.contact, email: f.email || null, phone: f.phone || null, sector: f.sector, city: f.city,
      website: f.website, message: f.message, page: f.page, ref: f.ref || null, lostEur: f.lostEur, consentText: consentText(ws.name),
    });
    return { ok: true };
  });
}
