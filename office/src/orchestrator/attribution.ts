// Atribución por motor de captación (los «cuatro motores» de Hormozi): frío, contenido (web y auditoría),
// referidos y anuncios. Mide los últimos 30 días y, con el gasto mensual de cada motor, el coste por
// interesado y por cliente: es el dato con el que se decide dónde poner el dinero.
import type { Lead, OfficeData } from "@/domain/types";

export type AcqEngine = "frio" | "contenido" | "referido" | "anuncios";
export const ENGINES: AcqEngine[] = ["frio", "contenido", "referido", "anuncios"];
export const ENGINE_LABEL: Record<AcqEngine, string> = {
  frio: "Contacto en frío", contenido: "Web y auditoría gratuita", referido: "Referidos de clientes", anuncios: "Anuncios",
};

export function engineOf(l: Pick<Lead, "source" | "metadata">): AcqEngine {
  const m = l.metadata.engine;
  if (m === "frio" || m === "contenido" || m === "referido" || m === "anuncios") return m;
  if (l.source === "referidos" || l.metadata.referredBy) return "referido";
  if (/^(meta|facebook|instagram|google-ads|tiktok)/.test(l.source)) return "anuncios";
  if (l.source === "lead-magnet" || l.metadata.inbound) return "contenido";
  return "frio";
}

export interface EngineRow {
  engine: AcqEngine;
  label: string;
  leads: number;
  contacted: number;
  interested: number;
  visits: number;
  won: number;
  revenueEur: number;
  spendEur: number;
  costPerInterested: number | null;
  costPerWon: number | null;
}

const WINDOW_MS = 30 * 24 * 3600 * 1000;

export function engineStats(d: Readonly<OfficeData>, now: string): { rows: EngineRow[]; best: AcqEngine | null; advice: string } {
  const since = new Date(now).getTime() - WINDOW_MS;
  const inWin = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() >= since;
  const spend = d.policy.acquisition?.monthlySpendEur ?? {};
  const rows = new Map<AcqEngine, EngineRow>(ENGINES.map((e) => [e, {
    engine: e, label: ENGINE_LABEL[e], leads: 0, contacted: 0, interested: 0, visits: 0, won: 0, revenueEur: 0,
    spendEur: Math.max(0, spend[e] ?? 0), costPerInterested: null, costPerWon: null,
  }]));
  for (const l of d.leads) {
    const r = rows.get(engineOf(l))!;
    if (inWin(l.createdAt)) {
      r.leads++;
      if (l.touches > 0) r.contacted++;
    }
    // Interesado: entregado a una persona, o respondió con interés, o llegó a reunión (por email, teléfono o formulario)
    const met = l.metadata.f_meeting === true || l.stage === "meeting" || l.stage === "won" || !!l.deal;
    const interested = l.handoff ? inWin(l.handoff.readyAt)
      : (met || (l.metadata.f_replied === true && l.metadata.positive !== false)) && inWin(l.updatedAt);
    if (interested) r.interested++;
    if ((l.handoff && ["visit", "won"].includes(l.handoff.status) && inWin(l.handoff.updatedAt)) || (!l.handoff && met && inWin(l.updatedAt))) r.visits++;
    if (l.deal && inWin(l.deal.wonAt)) { r.won++; r.revenueEur += l.deal.setup + l.deal.monthly; }
    else if (!l.deal && l.handoff?.status === "won" && inWin(l.handoff.updatedAt)) r.won++;
  }
  for (const r of rows.values()) {
    r.costPerInterested = r.spendEur > 0 && r.interested > 0 ? Math.round(r.spendEur / r.interested) : null;
    r.costPerWon = r.spendEur > 0 && r.won > 0 ? Math.round(r.spendEur / r.won) : null;
  }
  const list = [...rows.values()];
  // Mejor motor: el de menor coste por interesado con muestra mínima; sin gasto declarado, el que más interesados da
  const measured = list.filter((r) => r.costPerInterested !== null && r.interested >= 3).sort((a, b) => a.costPerInterested! - b.costPerInterested!);
  const best = measured[0]?.engine ?? ([...list].sort((a, b) => b.interested - a.interested)[0]?.interested ? [...list].sort((a, b) => b.interested - a.interested)[0]!.engine : null);
  let advice = "Aún no hay interesados en los últimos 30 días: deja que los motores trabajen una semana antes de mover dinero.";
  if (measured.length >= 2) {
    const [a, z] = [measured[0]!, measured[measured.length - 1]!];
    advice = `${a.label} consigue interesados a ${a.costPerInterested} € y ${z.label} a ${z.costPerInterested} €: mueve presupuesto hacia ${a.label.toLowerCase()}.`;
  } else if (best) {
    const b = rows.get(best)!;
    advice = list.some((r) => r.spendEur > 0)
      ? `${b.label} es el que más interesados trae (${b.interested}). Indica el gasto de cada motor para comparar el coste por interesado.`
      : `${b.label} es el que más interesados trae (${b.interested}). Indica cuánto gastas al mes en cada motor para ver el coste por interesado.`;
  }
  return { rows: list, best, advice };
}
