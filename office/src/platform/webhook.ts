// Webhooks entrantes por espacio de trabajo: /api/webhooks/<espacio>/... con la cabecera x-webhook-secret
// del espacio (Ajustes → Conexiones). Cada empresa tiene su propia URL y su propio secreto.
import { NextResponse } from "next/server";

import type { Engine } from "@/orchestrator/engine";

import { getEngines } from "./engines";
import { workspaceUsable } from "./plans";
import { getPlatform } from "./service";

export async function webhookEngine(req: Request, workspaceId: string): Promise<Engine | NextResponse> {
  const ws = await getPlatform().verifyWebhook(workspaceId, req.headers.get("x-webhook-secret"));
  if (!ws) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const usable = workspaceUsable(ws);
  if (!usable.ok) return NextResponse.json({ error: usable.reason }, { status: 402 });
  return getEngines().get(ws);
}
