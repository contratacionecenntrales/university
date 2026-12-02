import { handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireSuperAdmin } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => {
    await requireSuperAdmin(req);
    const o = await getPlatform().overview();
    const reg = getEngines();
    // Uso del mes de los espacios cargados (coste de IA y actividad)
    const list = await Promise.all(o.list.map(async (w) => {
      const u = await reg.usageOf(w.id);
      return { ...w, usage: u ? { costUsd: Math.round(u.current.costUsd * 100) / 100, sends: u.current.sends, leads: u.current.leads, meetings: u.current.meetings, capUsd: u.limits.monthlyCostUsd } : null };
    }));
    return { ...o, list, loadedEngines: reg.loaded().length, aiCostUsdMonth: Math.round(list.reduce((a, w) => a + (w.usage?.costUsd ?? 0), 0) * 100) / 100 };
  });
}
