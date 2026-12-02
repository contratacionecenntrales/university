// Webhooks entrantes por espacio de trabajo: /api/webhooks/<espacio>/... con la cabecera x-webhook-secret
// del espacio (Ajustes → Conexiones). Cada empresa tiene su propia URL y su propio secreto.
import { NextResponse } from "next/server";

import type { Engine } from "@/orchestrator/engine";

import { getEngines } from "./engines";
import { workspaceUsable } from "./plans";
import { getPlatform } from "./service";

// Límite por espacio: ventana de 60 s (configurable con WEBHOOK_RATE_PER_MIN)
const hits = new Map<string, number[]>();
function allowed(key: string): boolean {
  const max = Number(process.env.WEBHOOK_RATE_PER_MIN ?? 600);
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 20_000) hits.clear();
  return arr.length <= max;
}

export async function webhookEngine(req: Request, workspaceId: string): Promise<Engine | NextResponse> {
  if (!allowed(workspaceId)) {
    return NextResponse.json({ error: "Demasiadas peticiones: reduce la frecuencia" }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const ws = await getPlatform().verifyWebhook(workspaceId, req.headers.get("x-webhook-secret"));
  if (!ws) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const usable = workspaceUsable(ws);
  if (!usable.ok) return NextResponse.json({ error: usable.reason }, { status: 402 });
  return getEngines().get(ws);
}
