import { handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    return (await getEngine()).store.read((d) => {
      const lead = d.leads.find((l) => l.id === id);
      if (!lead) throw new Error("Lead no encontrado");
      return structuredClone({ lead, events: d.events.filter((e) => e.payload?.leadId === id).slice(-40) });
    });
  });
}
