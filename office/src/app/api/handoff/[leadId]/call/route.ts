import { z } from "zod";

import { body, handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  outcome: z.enum(["won", "visit", "interested", "later", "no", "no_answer"]),
  transcript: z.string().trim().min(1).max(20_000),
  durationSec: z.number().int().min(0).max(36_000).nullable().optional(),
}).strict();

/** Registra una llamada a un interesado (transcripción o notas): se analiza y actualiza el guion del sector. */
export function POST(req: Request, { params }: { params: Promise<{ leadId: string }> }) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "operate");
    const log = await engine.logCall(decodeURIComponent((await params).leadId), await body(req, Body), access.user.name || access.user.email);
    return { ok: true, analysis: log.analysis };
  });
}
