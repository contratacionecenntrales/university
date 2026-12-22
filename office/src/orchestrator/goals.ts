// Fase 3 · Director con objetivos: fija la meta de interesados por semana y el coste máximo por interesado,
// mide cada día y actúa dentro de límites. Lo que mueve dinero lo pregunta (riesgo alto); lo demás lo hace
// solo y lo deja escrito en su diario. Cuenta además los días seguidos sin que una persona tenga que intervenir.
import { upsertByTitle } from "@/brain/shared-brain";
import { emailBasis } from "@/compliance/rules";
import type { Lead, OfficeData } from "@/domain/types";

import { ENGINE_LABEL, ENGINES, engineOf as engineOfLead } from "./attribution";
import { cooldown, createDecision, emit, type TickCtx } from "./context";

export interface Goals {
  enabled: boolean;
  /** Interesados reales (listos para llamar) por semana. */
  interestedPerWeek: number;
  /** Coste máximo aceptable por interesado (con el gasto mensual declarado por motor). */
  maxCostPerInterestedEur: number;
  /** Límites dentro de los que el director puede mover la cuota diaria de envíos sin preguntar. */
  minDailySendCap: number;
  maxDailySendCap: number;
}

export const DEFAULT_GOALS: Goals = { enabled: false, interestedPerWeek: 10, maxCostPerInterestedEur: 60, minDailySendCap: 20, maxDailySendCap: 150 };

export interface DirectorLogEntry { at: string; tick: number; kind: "auto" | "ask" | "report" | "stop" | "human"; text: string }
export interface DirectorState {
  log: DirectorLogEntry[];
  /** Interesados por día (el último es el día en curso), hasta 28 días. */
  interestedDays: number[];
  /** Total acumulado al cerrar el último día (para calcular el del día). */
  interestedAtDayStart: number;
  lastHumanAt: string | null;
  lastHumanTick: number;
  lastReportDay: number;
}

export const emptyDirector = (): DirectorState => ({ log: [], interestedDays: [0], interestedAtDayStart: 0, lastHumanAt: null, lastHumanTick: 0, lastReportDay: 0 });

const state = (d: OfficeData): DirectorState => (d.director ??= emptyDirector());

export function logDirector(d: OfficeData, at: string, kind: DirectorLogEntry["kind"], text: string): void {
  const s = state(d);
  s.log.push({ at, tick: d.counters.tick, kind, text });
  if (s.log.length > 200) s.log.splice(0, s.log.length - 200);
}

/** Un lead pasa a interesado real (una sola vez): respuesta con interés, formulario, llamada o entrega a una persona. */
export function markInterested(d: OfficeData, lead: Lead, now: string): void {
  if (lead.metadata.interestedAt) return;
  lead.metadata.interestedAt = now;
  d.counters.interested = (d.counters.interested ?? 0) + 1;
  const s = state(d);
  s.interestedDays[s.interestedDays.length - 1] = (s.interestedDays.at(-1) ?? 0) + 1;
}

/** Una persona ha tenido que intervenir (decisión, pausa, cambio de política…): reinicia los días sin intervenir. */
export function touchHuman(d: OfficeData, at: string, what: string, log = true): void {
  const s = state(d);
  s.lastHumanAt = at;
  s.lastHumanTick = d.counters.tick;
  if (log) logDirector(d, at, "human", what);
}

/** Días seguidos sin intervención humana (días lógicos en simulación, reales en modo real). */
export function daysWithoutHuman(d: Readonly<OfficeData>, mode: "simulation" | "live", now: string): number {
  const s = d.director;
  if (mode === "simulation") return Math.floor((d.counters.tick - (s?.lastHumanTick ?? 0)) / Math.max(1, d.policy.simTicksPerDay));
  const since = s?.lastHumanAt ?? d.events[0]?.timestamp ?? now;
  return Math.max(0, Math.floor((new Date(now).getTime() - new Date(since).getTime()) / 86_400_000));
}

export interface GoalStatus {
  enabled: boolean;
  goal: number;
  last7: number;
  pacePct: number;
  weeklySpendEur: number;
  costPerInterested: number | null;
  maxCostPerInterestedEur: number;
  daysWithoutHuman: number;
  dailySendCap: number;
  log: DirectorLogEntry[];
}

export function goalStatus(d: Readonly<OfficeData>, mode: "simulation" | "live", now: string): GoalStatus {
  const g = d.policy.goals ?? DEFAULT_GOALS;
  const days = d.director?.interestedDays ?? [0];
  const last7 = days.slice(-7).reduce((a, b) => a + b, 0);
  const monthly = Object.values(d.policy.acquisition?.monthlySpendEur ?? {}).reduce<number>((a, b) => a + (b ?? 0), 0);
  const weeklySpendEur = Math.round((monthly * 7) / 30);
  return {
    enabled: g.enabled, goal: g.interestedPerWeek, last7,
    pacePct: g.interestedPerWeek ? Math.round((last7 / g.interestedPerWeek) * 100) : 0,
    weeklySpendEur, costPerInterested: weeklySpendEur > 0 && last7 > 0 ? Math.round(weeklySpendEur / last7) : null,
    maxCostPerInterestedEur: g.maxCostPerInterestedEur,
    daysWithoutHuman: daysWithoutHuman(d, mode, now), dailySendCap: d.policy.dailySendCap,
    log: (d.director?.log ?? []).slice(-30).reverse(),
  };
}

/** Cierre del día: guarda los interesados del día y, con el objetivo activo, el director actúa. */
export function runGoalDirector(ctx: TickCtx): void {
  const { d } = ctx;
  const s = state(d);
  s.interestedDays.push(0);
  if (s.interestedDays.length > 28) s.interestedDays.splice(0, s.interestedDays.length - 28);
  s.interestedAtDayStart = d.counters.interested ?? 0;

  const g = d.policy.goals;
  if (!g?.enabled) return;
  const st = goalStatus(d, ctx.mode, ctx.now);
  const daysOfData = s.interestedDays.length - 1;
  if (daysOfData < 3) return; // sin tres días de datos no hay ritmo que juzgar

  // 1) Ritmo: por debajo del 80 % del objetivo y con coste aceptable → más volumen (si la ley deja escribir en frío)
  const cap = d.policy.dailySendCap;
  const costOk = st.costPerInterested === null || st.costPerInterested <= g.maxCostPerInterestedEur;
  const coldBlocked = ctx.mode === "live" && !d.leads.some((l) => l.stage === "qualified" && !l.metadata.inbound && emailBasis(d, l).ok)
    && d.leads.some((l) => l.metadata.legalHold);
  const pendingCalls = d.leads.filter((l) => l.handoff?.status === "ready").length;
  if (st.pacePct < 80 && costOk) {
    if (coldBlocked) {
      if (cooldown(ctx, "goal-cold-blocked", d.policy.simTicksPerDay * 7)) {
        logDirector(d, ctx.now, "auto", `Vamos al ${st.pacePct} % del objetivo, pero el email en frío está retenido por la ley del país: el crecimiento depende de la web, los referidos y los anuncios.`);
      }
    } else if (cap < g.maxDailySendCap) {
      const next = Math.min(g.maxDailySendCap, Math.max(cap + 5, Math.round(cap * 1.25)));
      d.policy.dailySendCap = next;
      logDirector(d, ctx.now, "auto", `Ritmo al ${st.pacePct} % del objetivo (${st.last7}/${st.goal} interesados en 7 días): cuota diaria ${cap} → ${next} envíos (máximo permitido ${g.maxDailySendCap}).`);
      emit(ctx, { agentId: "director", type: "learning", message: `Objetivo: cuota diaria ${cap} → ${next} (ritmo ${st.pacePct} %)` });
    }
  }
  // 2) Demasiados interesados sin llamar: se baja el ritmo para no quemarlos (un interesado frío ya no compra)
  if ((st.pacePct > 150 || pendingCalls > Math.max(10, g.interestedPerWeek)) && cap > g.minDailySendCap) {
    const next = Math.max(g.minDailySendCap, Math.round(cap * 0.8));
    d.policy.dailySendCap = next;
    logDirector(d, ctx.now, "auto", `${pendingCalls} interesados esperan tu llamada (ritmo ${st.pacePct} %): cuota diaria ${cap} → ${next} para no dejarlos enfriar.`);
  }

  // 3) Dinero: un motor con gasto y coste por interesado muy por encima del máximo → se pregunta (riesgo alto)
  const spend = d.policy.acquisition?.monthlySpendEur ?? {};
  for (const e of ENGINES) {
    const monthly = spend[e] ?? 0;
    if (monthly <= 0) continue;
    const got = d.leads.filter((l) => engineOfLead(l) === e && typeof l.metadata.interestedAt === "string" && recent(ctx, l.metadata.interestedAt as string, 30)).length;
    const cpi = got ? monthly / got : Infinity;
    if (cpi <= g.maxCostPerInterestedEur * 1.5 || daysOfData < 7) continue;
    if (!cooldown(ctx, `goal-spend-${e}`, d.policy.simTicksPerDay * 14)) continue;
    const half = Math.round(monthly / 2);
    createDecision(ctx, {
      agentId: "director", kind: "decide", risk: "high", dedupeKey: `goal-spend-${e}`,
      title: `${ENGINE_LABEL[e]}: ${got ? `${Math.round(cpi)} € por interesado` : "sin interesados"} con ${monthly} €/mes`,
      context: `Tu máximo es ${g.maxCostPerInterestedEur} € por interesado. En los últimos 30 días ${ENGINE_LABEL[e].toLowerCase()} trajo ${got} interesado(s). Reducir el gasto libera presupuesto para el motor que mejor rinde.`,
      options: [
        { id: "half", label: `Bajar a ${half} €/mes`, description: "Lo apuntas en el proveedor; aquí queda registrado", recommended: true, action: { type: "set_engine_spend", engine: e, monthlyEur: half } },
        { id: "zero", label: "Pararlo (0 €)", description: "Apaga ese gasto", action: { type: "set_engine_spend", engine: e, monthlyEur: 0 } },
        { id: "keep", label: "Mantener", description: "Todavía está aprendiendo", action: { type: "noop" } },
      ],
    });
    logDirector(d, ctx.now, "ask", `Te pregunto por ${ENGINE_LABEL[e].toLowerCase()}: ${got ? `${Math.round(cpi)} €` : "∞"} por interesado frente a un máximo de ${g.maxCostPerInterestedEur} €.`);
  }

  // 4) Fuentes de leads que no responden nunca: se propone apagarlas (riesgo medio: se resuelve sola si tu política lo permite)
  for (const src of d.sources) {
    const seg = d.counters.bySource[src.id];
    if (!src.active || !seg || seg.contacted < 40 || seg.replied > 0) continue;
    if (!cooldown(ctx, `goal-source-${src.id}`, d.policy.simTicksPerDay * 14)) continue;
    createDecision(ctx, {
      agentId: "director", kind: "decide", risk: "medium", dedupeKey: `goal-source-${src.id}`,
      title: `Fuente sin respuestas: ${src.name}`,
      context: `${seg.contacted} contactados y ninguna respuesta. Seguir gastando envíos aquí resta interesados al objetivo.`,
      options: [
        { id: "off", label: "Apagar fuente", description: "Deja de buscar leads ahí", recommended: true, action: { type: "set_source_active", sourceId: src.id, active: false } },
        { id: "keep", label: "Mantener", description: "Darle más tiempo", action: { type: "noop" } },
      ],
    });
    logDirector(d, ctx.now, "ask", `Propongo apagar la fuente «${src.name}»: ${seg.contacted} contactados sin respuesta.`);
  }

  // 5) Informe semanal del objetivo
  const day = Math.floor(d.counters.tick / Math.max(1, d.policy.simTicksPerDay));
  if (ctx.mode === "live" ? daysOfData % 7 === 0 : day - s.lastReportDay >= 7) {
    s.lastReportDay = day;
    const text = `Semana: ${st.last7} interesados de ${st.goal} (${st.pacePct} %). ${st.costPerInterested !== null ? `Coste por interesado ${st.costPerInterested} € (máx. ${g.maxCostPerInterestedEur} €). ` : ""}Cuota diaria ${d.policy.dailySendCap}. Días sin que intervengas: ${st.daysWithoutHuman}.`;
    logDirector(d, ctx.now, "report", text);
    upsertByTitle(d, { category: "learning", priority: 2, title: "Objetivo semanal", content: text, tags: ["objetivo", "director"] }, "director", ctx.now);
    emit(ctx, { agentId: "director", type: "learning", message: `Informe del objetivo: ${st.last7}/${st.goal} interesados` });
  }
}

function recent(ctx: TickCtx, iso: string, days: number): boolean {
  return new Date(ctx.now).getTime() - new Date(iso).getTime() <= days * 86_400_000;
}

