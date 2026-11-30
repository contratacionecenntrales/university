import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireSuperAdmin } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Patch = z.object({
  suspended: z.boolean().optional(),
  plan: z.enum(["starter", "growth", "scale"]).optional(),
  status: z.enum(["trialing", "active", "past_due", "canceled"]).optional(),
  extendTrialDays: z.number().int().min(1).max(90).optional(),
}).strict();

/** Acciones de soporte: suspender, cambiar plan/estado o ampliar la prueba (quedan en la auditoría). */
export function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const admin = await requireSuperAdmin(req);
    const { id } = await params;
    const b = await body(req, Patch);
    const p = getPlatform();
    if (b.suspended !== undefined) await p.suspend(admin.user.id, id, b.suspended);
    if (b.plan || b.status || b.extendTrialDays) {
      const ws = await p.store.read((d) => d.workspaces.find((w) => w.id === id) ?? null);
      const base = ws?.trialEndsAt && new Date(ws.trialEndsAt) > new Date() ? new Date(ws.trialEndsAt) : new Date();
      await p.setSubscription(id, {
        ...(b.plan ? { plan: b.plan } : {}), ...(b.status ? { status: b.status } : {}),
        ...(b.extendTrialDays ? { status: "trialing" as const, trialEndsAt: new Date(base.getTime() + b.extendTrialDays * 86_400_000).toISOString() } : {}),
      }, admin.user.id, "admin");
    }
    await getEngines().refresh(id);
    return { ok: true };
  });
}
