import { handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { workspaceEngine } from "@/platform/http";
import { PLANS } from "@/platform/plans";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Uso del mes (IA, envíos, llamadas, leads, reuniones), histórico y límites del plan. */
export function GET(req: Request) {
  return handle(async () => {
    const { access } = await workspaceEngine(req, "read");
    const u = await getEngines().usageOf(access.workspace.id);
    const plan = PLANS[access.workspace.plan];
    return { ...u, plan: { id: plan.id, name: plan.name, seats: plan.seats, maxDailySends: plan.maxDailySends, aiBudgetUsdMonth: plan.aiBudgetUsdMonth } };
  });
}
