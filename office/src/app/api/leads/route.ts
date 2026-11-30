import { handle } from "@/lib/http";
import { LEAD_STAGES, type LeadStage } from "@/domain/types";
import { engineFor } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Lead Vault: listado filtrable (?stage=&q=&limit=&offset=). */
export function GET(req: Request) {
  return handle(async () => {
    const url = new URL(req.url);
    const stage = url.searchParams.get("stage") as LeadStage | null;
    const q = (url.searchParams.get("q") ?? "").toLowerCase().trim();
    const limit = Math.min(200, Number(url.searchParams.get("limit") ?? 50));
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
    return (await engineFor(req, "read")).store.read((d) => {
      let rows = d.leads;
      if (stage && LEAD_STAGES.includes(stage)) rows = rows.filter((l) => l.stage === stage);
      if (q) rows = rows.filter((l) => `${l.company} ${l.contact} ${l.email ?? ""} ${l.sector} ${l.city}`.toLowerCase().includes(q));
      const sorted = [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return {
        total: sorted.length,
        items: structuredClone(sorted.slice(offset, offset + limit).map(({ history, ...rest }) => ({ ...rest, historyCount: history.length }))),
      };
    });
  });
}
