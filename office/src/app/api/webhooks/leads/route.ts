import { body, checkWebhook, handle } from "@/lib/http";
import { IngestBody } from "@/lib/schemas";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Entrada de leads reales: n8n, Apify, formularios web, CSV... */
export function POST(req: Request) {
  const denied = checkWebhook(req);
  if (denied) return denied;
  return handle(async () => {
    const { source, leads } = await body(req, IngestBody);
    return (await getEngine()).ingestLeads(leads, source);
  });
}
