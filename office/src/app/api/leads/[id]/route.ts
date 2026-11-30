import { handle } from "@/lib/http";
import { engineFor } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    return (await engineFor(req, "read")).store.read((d) => {
      const lead = d.leads.find((l) => l.id === id);
      if (!lead) throw new Error("Lead no encontrado");
      return structuredClone({ lead, events: d.events.filter((e) => e.payload?.leadId === id).slice(-40) });
    });
  });
}
