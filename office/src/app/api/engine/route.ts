import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  action: z.enum(["tick", "start", "stop", "reset"]),
  ticks: z.number().int().min(1).max(500).optional(),
});

/** Control del motor. `tick` sirve también para cron externo (n8n, Vercel Cron) en despliegues serverless. */
export function POST(req: Request) {
  return handle(async () => {
    const { action, ticks } = await body(req, Body);
    const e = await getEngine();
    if (action === "tick") await e.runTicks(ticks ?? 1);
    if (action === "start") await e.setPolicy({ autopilot: true });
    if (action === "stop") await e.setPolicy({ autopilot: false });
    if (action === "reset") { await e.setPolicy({ autopilot: false }); await e.reset(); }
    return { ok: true, running: e.running };
  });
}
