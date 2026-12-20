import { z } from "zod";

import { CAMPAIGNS } from "@/campaigns/asturias";
import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { workspaceEngine } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Campañas disponibles para aplicar. */
export function GET(req: Request) {
  return handle(async () => {
    await workspaceEngine(req, "read");
    return Object.values(CAMPAIGNS).map((c) => ({ id: c.id, name: c.name, region: c.region, sectors: c.sectors.map((s) => s.label),
      municipalities: c.municipalities.length, steps: c.steps.length, offer: c.offer, signature: c.signature, readyCriteria: c.readyCriteria }));
  });
}

const Body = z.object({
  preset: z.string().max(80),
  signature: z.string().min(10, "Escribe tu firma: nombre, empresa y teléfono (obligatorio identificarte)").max(600),
  dailySendCap: z.number().int().min(5).max(2000).optional(),
}).strict();

/** Aplica una campaña al espacio: playbook, secuencia, modo «llamas tú» y fuentes por sector. */
export function POST(req: Request) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "configure");
    const b = await body(req, Body);
    const c = CAMPAIGNS[b.preset];
    if (!c) throw new PlatformError("Campaña no encontrada", 404);
    if (b.signature.includes("[Tu nombre]")) throw new PlatformError("Sustituye los marcadores de la firma por tus datos reales");
    await engine.applyCampaign(c, { signature: b.signature, dailySendCap: b.dailySendCap });
    if (access.workspace.kind === "live") {
      // Fuentes de leads por sector: tu flujo de n8n recibe {source: <sector>} y busca en los municipios de la campaña
      await getPlatform().updateWorkspace(access, { profile: { leadSources: c.sectors.map((s) => s.key) } });
      await getEngines().refresh(access.workspace.id);
    }
    await getPlatform().log({ workspaceId: access.workspace.id, userId: access.user.id, action: "campaign.applied", detail: { preset: c.id } });
    return { ok: true, campaign: { id: c.id, name: c.name } };
  });
}
