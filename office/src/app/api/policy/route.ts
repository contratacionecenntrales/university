import { z } from "zod";

import { body, handle } from "@/lib/http";
import { engineFor } from "@/platform/http";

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
  maxActiveLeads: z.number().int().min(100).max(1_000_000).optional(),
  simTicksPerDay: z.number().int().min(10).max(100000).optional(),
  handoff: z.object({ enabled: z.boolean().optional() }).strict().optional(),
  network: z.object({ share: z.boolean().optional(), use: z.boolean().optional() }).strict().optional(),
  goals: z.object({
    enabled: z.boolean().optional(),
    interestedPerWeek: z.number().int().min(1).max(10_000).optional(),
    maxCostPerInterestedEur: z.number().min(1).max(100_000).optional(),
    minDailySendCap: z.number().int().min(0).max(100_000).optional(),
    maxDailySendCap: z.number().int().min(1).max(100_000).optional(),
  }).strict().optional(),
  acquisition: z.object({
    monthlySpendEur: z.object(Object.fromEntries(["frio", "contenido", "referido", "anuncios"].map((k) => [k, z.number().min(0).max(10_000_000).optional()]))).strict().optional(),
  }).strict().optional(),
  growth: z.object({
    leadMagnet: z.boolean().optional(),
    inboundPerDay: z.number().int().min(0).max(500).optional(),
    depositEur: z.number().min(0).max(10000).optional(),
    annualOffer: z.boolean().optional(),
    testimonials: z.boolean().optional(),
    offerTesting: z.boolean().optional(),
  }).optional(),
  economics: z.object({
    usdToEur: z.number().min(0.01).max(10).optional(),
    fixedCostPerDayEur: z.number().min(0).max(100000).optional(),
    expectedLifetimeMonths: z.number().min(1).max(240).optional(),
  }).optional(),
  timing: z.object({
    followupAfterHours: z.number().min(1).max(24 * 60).optional(),
    callRetryAfterHours: z.number().min(1).max(24 * 60).optional(),
    closeAfterMeetingHours: z.number().min(1).max(24 * 60).optional(),
    leadFetchEveryMinutes: z.number().min(1).max(24 * 60).optional(),
    directorSummaryEveryHours: z.number().min(1).max(24 * 30).optional(),
    reactivateAfterDays: z.number().min(1).max(3650).optional(),
  }).optional(),
  thresholds: z.object({
    bounceRatePct: z.number().min(0).max(100).optional(),
    spamRatePct: z.number().min(0).max(100).optional(),
    replyRateDropPct: z.number().min(0).max(100).optional(),
    minSampleForAB: z.number().int().min(10).max(100000).optional(),
  }).optional(),
}).strict();

export function GET(req: Request) {
  return handle(async () => (await (await engineFor(req, "read")).snapshot()).policy);
}

export function PATCH(req: Request) {
  return handle(async () => {
    const patch = await body(req, Patch);
    return (await engineFor(req, "configure")).setPolicy(patch);
  });
}
