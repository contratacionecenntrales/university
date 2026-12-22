// Fase 3 · Aprendizaje entre empresas (anónimo). Cada espacio real aporta cifras agregadas por sector
// (qué familia de ángulo responde más, qué técnicas de llamada preceden a un «sí»). La plataforma las junta
// y solo publica una celda si la respaldan al menos K_MIN empresas distintas: nunca nombres, emails ni textos.
// Cada espacio usa la red como punto de partida (prior del bandido, pistas al Copywriter y al guion)
// y sus propios datos mandan en cuanto los tiene.
import { upsertByTitle } from "@/brain/shared-brain";
import type { OfficeData } from "@/domain/types";

import { POSITIVE, TECHNIQUES } from "./calls";

export const K_MIN = 3;
export const MIN_SENT = 100;
export const MIN_CALLS = 10;

export type AngleFamily = "dolor" | "ahorro" | "prueba_social" | "oferta" | "curiosidad" | "otro";
export const FAMILY_LABEL: Record<AngleFamily, string> = {
  dolor: "Lo que pierde (llamadas, clientes)", ahorro: "Ahorro de tiempo o dinero", prueba_social: "Caso de un negocio parecido",
  oferta: "Oferta o prueba gratis", curiosidad: "Pregunta / curiosidad", otro: "Otros",
};

/** Agrupa un ángulo libre («llamadas perdidas», «caso de éxito del sector»…) en una familia comparable entre empresas. */
export function angleFamily(angle: string): AngleFamily {
  const a = angle.toLowerCase();
  if (/(perd|pierd|escap|sin atender|no cog|fuga)/.test(a)) return "dolor";
  if (/(caso|[eé]xito|vecin|cliente|testimonio|otros? negocio|referencia)/.test(a)) return "prueba_social";
  if (/(ahorr|tiempo|coste|cost|eficien|horas)/.test(a)) return "ahorro";
  if (/(gratis|prueba|auditor|oferta|descuento|garant)/.test(a)) return "oferta";
  if (/(pregunta|curios|sab[ií]as|\?)/.test(a)) return "curiosidad";
  return "otro";
}

export interface Contribution {
  sectors: Record<string, { angles: Partial<Record<AngleFamily, { sent: number; replies: number }>>; techniques: Record<string, { uses: number; yes: number }>; calls: number; callsYes: number }>;
}

/** Lo que aporta un espacio: solo contadores por sector, sin ningún dato de personas o empresas. */
export function contribution(d: Readonly<OfficeData>): Contribution {
  const sectors: Contribution["sectors"] = {};
  const sec = (s: string) => (sectors[s] ??= { angles: {}, techniques: {}, calls: 0, callsYes: 0 });
  // Envíos y respuestas por variante, atribuidos al sector del lead que la recibió
  const variantAngle = new Map<string, AngleFamily>();
  for (const e of d.experiments) for (const v of e.variants) variantAngle.set(v.id, angleFamily(v.angle));
  for (const l of d.leads) {
    if (!l.variantId || l.touches === 0) continue;
    const fam = variantAngle.get(l.variantId);
    if (!fam) continue;
    const cell = (sec(l.sector).angles[fam] ??= { sent: 0, replies: 0 });
    cell.sent += 1;
    if (l.metadata.f_replied) cell.replies += 1;
  }
  for (const c of d.calls ?? []) {
    if (c.outcome === "no_answer") continue;
    const s = sec(c.sector);
    const yes = POSITIVE.has(c.outcome);
    s.calls += 1; if (yes) s.callsYes += 1;
    for (const t of c.analysis.techniques) { const x = (s.techniques[t] ??= { uses: 0, yes: 0 }); x.uses += 1; if (yes) x.yes += 1; }
  }
  return { sectors };
}

export interface NetworkInsights {
  updatedAt: string;
  /** Empresas que aportan (solo el número). */
  contributors: number;
  sectors: Record<string, {
    angles: { family: AngleFamily; label: string; sent: number; replyRate: number; companies: number }[];
    techniques: { id: string; label: string; uses: number; yesRate: number; lift: number; companies: number }[];
  }>;
}

/** Junta las aportaciones. Una celda solo se publica con ≥ K_MIN empresas y muestra suficiente. */
export function aggregate(contribs: Contribution[], now: string): NetworkInsights {
  type A = { sent: number; replies: number; n: number };
  type T = { uses: number; yes: number; n: number };
  const acc = new Map<string, { angles: Map<AngleFamily, A>; techs: Map<string, T>; calls: number; yes: number; callN: number }>();
  for (const c of contribs) {
    for (const [sector, s] of Object.entries(c.sectors)) {
      const a = acc.get(sector) ?? { angles: new Map(), techs: new Map(), calls: 0, yes: 0, callN: 0 };
      for (const [fam, v] of Object.entries(s.angles) as [AngleFamily, { sent: number; replies: number }][]) {
        if (!v.sent) continue;
        const x = a.angles.get(fam) ?? { sent: 0, replies: 0, n: 0 };
        x.sent += v.sent; x.replies += v.replies; x.n += 1;
        a.angles.set(fam, x);
      }
      if (s.calls > 0) { a.calls += s.calls; a.yes += s.callsYes; a.callN += 1; }
      for (const [t, v] of Object.entries(s.techniques)) {
        const x = a.techs.get(t) ?? { uses: 0, yes: 0, n: 0 };
        x.uses += v.uses; x.yes += v.yes; x.n += 1;
        a.techs.set(t, x);
      }
      acc.set(sector, a);
    }
  }
  const sectors: NetworkInsights["sectors"] = {};
  for (const [sector, a] of acc) {
    const angles = [...a.angles].filter(([, v]) => v.n >= K_MIN && v.sent >= MIN_SENT)
      .map(([family, v]) => ({ family, label: FAMILY_LABEL[family], sent: v.sent, replyRate: v.replies / v.sent, companies: v.n }))
      .sort((x, y) => y.replyRate - x.replyRate);
    const base = a.calls ? a.yes / a.calls : 0;
    const techniques = a.callN >= K_MIN && a.calls >= MIN_CALLS ? [...a.techs].filter(([, v]) => v.n >= K_MIN && v.uses >= 5)
      .map(([id, v]) => ({ id, label: TECHNIQUES.find((t) => t.id === id)?.label ?? id, uses: v.uses, yesRate: v.yes / v.uses, lift: base ? v.yes / v.uses / base : 0, companies: v.n }))
      .sort((x, y) => y.lift - x.lift) : [];
    if (angles.length || techniques.length) sectors[sector] = { angles, techniques };
  }
  return { updatedAt: now, contributors: contribs.length, sectors };
}

/** Prior del bandido para una variante en un sector: pseudo-envíos con la tasa de la red (máx. 30). */
export function networkPrior(d: Readonly<OfficeData>, angle: string, sector: string): { a: number; b: number } | null {
  if (d.policy.network?.use === false) return null;
  const cell = d.network?.sectors[sector]?.angles.find((x) => x.family === angleFamily(angle));
  if (!cell) return null;
  const m = Math.min(30, cell.sent / 10);
  return { a: cell.replyRate * m, b: (1 - cell.replyRate) * m };
}

/** Técnicas de llamada probadas en otras empresas del sector (lift ≥ 1,2). */
export function networkTechniques(d: Readonly<OfficeData>, sector: string): NetworkInsights["sectors"][string]["techniques"] {
  if (d.policy.network?.use === false) return [];
  return (d.network?.sectors[sector]?.techniques ?? []).filter((t) => t.lift >= 1.2).slice(0, 3);
}

/** Guarda la red en el espacio y deja la pista al Copywriter en el Shared Brain. */
export function applyNetwork(d: OfficeData, n: NetworkInsights, now: string): void {
  d.network = n;
  if (d.policy.network?.use === false) return;
  const mine = new Set([...(d.campaign?.sectors.map((s) => s.label) ?? []), ...d.leads.slice(-500).map((l) => l.sector)]);
  const lines: string[] = [];
  for (const [sector, s] of Object.entries(n.sectors)) {
    if (!mine.has(sector)) continue;
    const top = s.angles[0];
    if (top) lines.push(`• ${sector}: el ángulo «${top.label}» responde al ${(top.replyRate * 100).toFixed(1)} % (${top.companies} empresas, ${top.sent} envíos)`);
    const t = s.techniques[0];
    if (t && t.lift >= 1.2) lines.push(`• ${sector} en llamada: «${t.label}» (${Math.round(t.yesRate * 100)} % de «sí»)`);
  }
  if (lines.length) {
    upsertByTitle(d, {
      category: "knowledge", priority: 3, title: "Lo que funciona en otras empresas", tags: ["red", "anónimo"],
      content: `Datos agregados y anónimos de otras empresas de la red (mínimo ${K_MIN} por dato). Úsalos como punto de partida; tus propios resultados mandan.\n${lines.join("\n")}`,
      scope: ["copywriter", "strategist", "caller", "handoff"],
    }, "director", now);
  }
}
