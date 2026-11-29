import { z } from "zod";

import { entriesFor } from "@/brain/shared-brain";
import { body, handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export function GET(_req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    const e = await getEngine();
    return e.store.read((d) => {
      const agent = d.agents.find((a) => a.id === id);
      if (!agent) throw new Error("Agente no encontrado");
      return structuredClone({
        agent,
        rules: entriesFor(d, id),
        events: d.events.filter((ev) => ev.agentId === id).slice(-60).reverse(),
        decisions: d.decisions.filter((x) => x.agentId === id && x.status === "pending"),
        workingOn: d.leads.filter((l) => l.lockedBy === id).map((l) => ({ id: l.id, company: l.company, stage: l.stage })),
      });
    });
  });
}

const Body = z.object({ action: z.enum(["pause", "resume"]), reason: z.string().max(300).optional() });

export function POST(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    const { action, reason } = await body(req, Body);
    await (await getEngine()).setAgentPaused(id, action === "pause", reason || "Pausa manual");
    return { ok: true };
  });
}
