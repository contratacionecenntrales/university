import { NextResponse } from "next/server";

import { body, handle } from "@/lib/http";
import { IngestBody } from "@/lib/schemas";
import { webhookEngine } from "@/platform/webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Entrada de leads reales del espacio: n8n, Apify, formularios web, CSV... */
export async function POST(req: Request, { params }: { params: Promise<{ workspace: string }> }) {
  const engine = await webhookEngine(req, (await params).workspace);
  if (engine instanceof NextResponse) return engine;
  return handle(async () => {
    const { source, leads } = await body(req, IngestBody);
    return engine.ingestLeads(leads, source);
  });
}
