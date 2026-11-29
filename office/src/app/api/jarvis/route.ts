import { z } from "zod";

import { askJarvis, briefing, brainFromEnv } from "@/jarvis/jarvis";
import { body, handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Briefing actual + conversación + propuestas pendientes. */
export function GET() {
  return handle(async () => {
    const e = await getEngine();
    return e.store.read((d) => structuredClone({
      mode: brainFromEnv(e).mode,
      briefing: briefing(d, e.mode),
      messages: d.jarvis.messages.slice(-60),
      proposals: d.jarvis.proposals.filter((p) => p.status === "pending"),
    }));
  });
}

const Body = z.object({ message: z.string().min(1).max(2000) });

/** Habla con Jarvis. */
export function POST(req: Request) {
  return handle(async () => {
    const { message } = await body(req, Body);
    return askJarvis(await getEngine(), message);
  });
}
