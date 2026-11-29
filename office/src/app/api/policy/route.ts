import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Patch = z.object({
  autopilot: z.boolean().optional(),
  tickMs: z.number().int().min(250).max(60000).optional(),
  autoResolveMaxRisk: z.enum(["none", "low", "medium", "high"]).optional(),
  autoResolveAfterTicks: z.number().int().min(0).max(1000).optional(),
  autoPauseDegradedChannels: z.boolean().optional(),
  autoRotateWinners: z.boolean().optional(),
  dailySendCap: z.number().int().min(0).max(100000).optional(),
  dailyBudgetUsd: z.number().min(0).max(100000).optional(),
  directorEveryTicks: z.number().int().min(1).max(1000).optional(),
  thresholds: z.object({
    bounceRatePct: z.number().min(0).max(100).optional(),
    spamRatePct: z.number().min(0).max(100).optional(),
    replyRateDropPct: z.number().min(0).max(100).optional(),
    minSampleForAB: z.number().int().min(10).max(100000).optional(),
  }).optional(),
}).strict();

export function GET() {
  return handle(async () => (await (await getEngine()).snapshot()).policy);
}

export function PATCH(req: Request) {
  return handle(async () => {
    const patch = await body(req, Patch);
    const e = await getEngine();
    return e.setPolicy(patch as Parameters<typeof e.setPolicy>[0]);
  });
}
