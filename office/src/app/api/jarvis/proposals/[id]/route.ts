import { z } from "zod";

import { decideProposal } from "@/jarvis/jarvis";
import { body, handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ approve: z.boolean() });

/** El humano confirma (approve: true) o cancela una acción propuesta por Jarvis. */
export function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const { approve } = await body(req, Body);
    try {
      return await decideProposal(await getEngine(), id, approve);
    } catch (e) {
      if (e instanceof Error && /ya fue decidida/.test(e.message)) {
        return new Response(JSON.stringify({ error: e.message }), { status: 409, headers: { "content-type": "application/json" } });
      }
      throw e;
    }
  });
}
