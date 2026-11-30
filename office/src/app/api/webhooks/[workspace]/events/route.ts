import { NextResponse } from "next/server";

import { body, handle } from "@/lib/http";
import { ExternalEvent } from "@/lib/schemas";
import { webhookEngine } from "@/platform/webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Desenlaces reales del espacio: respuestas, rebotes, quejas, bajas, llamadas, reuniones, cobros y bajas de clientes. */
export async function POST(req: Request, { params }: { params: Promise<{ workspace: string }> }) {
  const engine = await webhookEngine(req, (await params).workspace);
  if (engine instanceof NextResponse) return engine;
  return handle(async () => {
    await engine.externalEvent(await body(req, ExternalEvent));
    return { ok: true };
  });
}
