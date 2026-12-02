import { NextResponse } from "next/server";
import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireAccess } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Patch = z.object({
  name: z.string().max(120).optional(),
  profile: z.object({
    sector: z.string().max(120).optional(),
    website: z.string().max(300).optional(),
    country: z.string().max(60).optional(),
    leadSources: z.array(z.string().min(1).max(60)).max(20).optional(),
    weeklyEmail: z.boolean().optional(),
  }).strict().optional(),
  onboardingDone: z.boolean().optional(),
}).strict();

export function PATCH(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    const w = await getPlatform().updateWorkspace(ctx, await body(req, Patch));
    await getEngines().refresh(w.id);
    const { webhookSecret: _s, ...view } = w;
    return view;
  });
}

const Delete = z.object({ confirmName: z.string().max(120) }).strict();

/** Baja del espacio: borra sus datos de forma irreversible (solo el propietario). */
export function DELETE(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "owner");
    await getPlatform().deleteWorkspace(ctx, (await body(req, Delete)).confirmName);
    await getEngines().drop(ctx.workspace.id);
    return NextResponse.json({ ok: true });
  });
}
