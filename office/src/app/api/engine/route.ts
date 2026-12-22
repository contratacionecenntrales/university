import { z } from "zod";

import { body, handle } from "@/lib/http";
import { PlatformError } from "@/platform/service";
import { workspaceEngine } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  action: z.enum(["tick", "start", "stop", "reset", "emergency_stop", "resume_all"]),
  ticks: z.number().int().min(1).max(500).optional(),
});

/** Control del motor. `tick` sirve también para cron externo (n8n, Vercel Cron) en despliegues serverless. */
export function POST(req: Request) {
  return handle(async () => {
    const { action, ticks } = await body(req, Body);
    const { engine: e, access } = await workspaceEngine(req, "operate");
    // Reiniciar un espacio REAL borra sus datos: solo el propietario
    if (action === "reset" && access.workspace.kind === "live" && access.role !== "owner") {
      throw new PlatformError("Solo el propietario puede reiniciar un espacio real (borra todos sus datos)", 403);
    }
    if (action === "tick") await e.runTicks(ticks ?? 1);
    if (action === "emergency_stop") await e.emergencyStop(access.user.name || access.user.email);
    if (action === "resume_all") await e.resumeAfterEmergency(access.user.name || access.user.email);
    if (action === "start") await e.setPolicy({ autopilot: true });
    if (action === "stop") await e.setPolicy({ autopilot: false });
    if (action === "reset") { await e.setPolicy({ autopilot: false }); await e.reset(); }
    return { ok: true, running: e.running };
  });
}
