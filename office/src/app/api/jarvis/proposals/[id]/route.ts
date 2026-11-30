import { z } from "zod";

import { decideProposal } from "@/jarvis/jarvis";
import { body, handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ approve: z.boolean() });

/** El humano confirma (approve: true) o cancela una acción propuesta por Jarvis. */
export function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const { approve } = await body(req, Body);
    const { engine, access } = await workspaceEngine(req, "configure");
    const proposal = await engine.store.read((d) => d.jarvis.proposals.find((p) => p.id === id) ?? null);
    // Reiniciar un espacio REAL borra sus datos: solo el propietario, también cuando lo propone Jarvis
    if (approve && proposal?.tool === "reiniciar_oficina" && access.workspace.kind === "live" && access.role !== "owner") {
      throw new PlatformError("Solo el propietario puede reiniciar un espacio real (borra todos sus datos)", 403);
    }
    try {
      const r = await decideProposal(engine, id, approve);
      if (approve && proposal) await getPlatform().log({ workspaceId: access.workspace.id, userId: access.user.id, action: "jarvis.proposal_approved", detail: { tool: proposal.tool } });
      return r;
    } catch (e) {
      if (e instanceof Error && /ya fue decidida/.test(e.message)) {
        return new Response(JSON.stringify({ error: e.message }), { status: 409, headers: { "content-type": "application/json" } });
      }
      throw e;
    }
  });
}
