import { body, checkWebhook, handle } from "@/lib/http";
import { ExternalEvent } from "@/lib/schemas";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Desenlaces reales: respuestas, rebotes, quejas, bajas y resultados de llamadas. */
export function POST(req: Request) {
  const denied = checkWebhook(req);
  if (denied) return denied;
  return handle(async () => {
    await (await getEngine()).externalEvent(await body(req, ExternalEvent));
    return { ok: true };
  });
}
