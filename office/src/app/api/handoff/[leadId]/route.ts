import { z } from "zod";

import { body, handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Patch = z.object({
  status: z.enum(["ready", "called", "visit", "won", "later", "lost"]).optional(),
  note: z.string().max(1000).optional(),
  visitAt: z.string().datetime({ offset: true }).nullable().optional(),
}).strict();

/** Actualiza un interesado: llamado, visita agendada, ganado, más adelante o descartado (+ nota). */
export function PATCH(req: Request, { params }: { params: Promise<{ leadId: string }> }) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "operate");
    await engine.updateHandoff(decodeURIComponent((await params).leadId), await body(req, Patch), access.user.name || access.user.email);
    return { ok: true };
  });
}
