import { z } from "zod";

import { CAMPAIGNS } from "@/campaigns/asturias";
import { buildSpainCampaign, REGIONES, SECTORES_ES } from "@/campaigns/spain";
import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { workspaceEngine } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const info = (c: (typeof CAMPAIGNS)[string]) => ({ id: c.id, name: c.name, region: c.region, sectors: c.sectors.map((s) => s.label),
  municipalities: c.municipalities.length, steps: c.steps.length, offer: c.offer, signature: c.signature, readyCriteria: c.readyCriteria });

/** Campañas listas, y lo necesario para generar una a medida (comunidades y sectores de España). */
export function GET(req: Request) {
  return handle(async () => {
    await workspaceEngine(req, "read");
    const spain = buildSpainCampaign();
    return {
      presets: [{ ...info(spain), id: "espana" }, ...Object.values(CAMPAIGNS).map(info)],
      regions: REGIONES.map((r) => ({ key: r.key, label: r.label, municipalities: r.provinces.reduce((n, p) => n + p.cities.length, 0) })),
      sectors: SECTORES_ES.map((s) => ({ key: s.key, label: s.label })),
    };
  });
}

const Body = z.object({
  preset: z.string().max(80),
  /** Solo con preset «espana»: comunidades y sectores (vacío = todos). */
  regions: z.array(z.string().max(40)).max(30).optional(),
  sectors: z.array(z.string().max(40)).max(40).optional(),
  signature: z.string().min(10, "Escribe tu firma: nombre, empresa y teléfono (obligatorio identificarte)").max(600),
  dailySendCap: z.number().int().min(5).max(2000).optional(),
}).strict();

/** Aplica una campaña al espacio: playbook, secuencia, modo «llamas tú» y fuentes por sector. */
export function POST(req: Request) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "configure");
    const b = await body(req, Body);
    const c = b.preset === "espana" ? buildSpainCampaign({ regions: b.regions, sectors: b.sectors }) : CAMPAIGNS[b.preset];
    if (!c) throw new PlatformError("Campaña no encontrada", 404);
    if (b.signature.includes("[Tu nombre]")) throw new PlatformError("Sustituye los marcadores de la firma por tus datos reales");
    await engine.applyCampaign(c, { signature: b.signature, dailySendCap: b.dailySendCap });
    if (access.workspace.kind === "live") {
      // Fuentes de leads por sector: tu flujo de n8n recibe {source: <sector>, campaign: {…}} y busca en los municipios de la campaña
      await getPlatform().updateWorkspace(access, { profile: { leadSources: c.sectors.map((s) => s.key) } });
      await getEngines().refresh(access.workspace.id);
    }
    await getPlatform().log({ workspaceId: access.workspace.id, userId: access.user.id, action: "campaign.applied",
      detail: { preset: b.preset, campaign: c.id, municipalities: c.municipalities.length, sectors: c.sectors.length } });
    return { ok: true, campaign: { id: c.id, name: c.name, municipalities: c.municipalities.length, sectors: c.sectors.length } };
  });
}
