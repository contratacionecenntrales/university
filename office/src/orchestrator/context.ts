import type { Connectors } from "@/connectors/types";
import type { Agent, AgentEvent, Decision, DecisionOption, FunnelStep, Lead, OfficeData, Risk } from "@/domain/types";
import { type Rng, uid } from "@/lib/sim";
import { emptyModel, isReady, train } from "@/lib/learner";

import { track, usage as monthlyUsage } from "./usage";

/** Contexto de un tick: estado, reloj, aleatoriedad, conectores y helpers de trazabilidad. */
export interface TickCtx {
  d: OfficeData;
  tick: number;
  now: string;
  rng: Rng;
  connectors: Connectors;
  mode: "simulation" | "live";
  /** Tareas hechas por agente en este tick. */
  work: Map<string, number>;
  /** Límites del plan del espacio (los fija la plataforma). */
  limits?: { maxDailySends: number | null; monthlyCostUsd?: number | null };
}

export function emit(ctx: TickCtx, e: Omit<AgentEvent, "id" | "tick" | "timestamp">): AgentEvent {
  const ev: AgentEvent = { id: uid("ev"), tick: ctx.tick, timestamp: ctx.now, ...e };
  ctx.d.events.push(ev);
  return ev;
}

export function agent(ctx: TickCtx, id: string): Agent {
  const a = ctx.d.agents.find((x) => x.id === id);
  if (!a) throw new Error(`Agente desconocido: ${id}`);
  return a;
}

/** Registra trabajo de un agente (estado "working" + tarea actual + métricas). */
export function did(ctx: TickCtx, agentId: string, task: string, n = 1): void {
  const a = agent(ctx, agentId);
  a.currentTask = task;
  a.metrics.tasksTotal += n;
  ctx.work.set(agentId, (ctx.work.get(agentId) ?? 0) + n);
}

export function charge(ctx: TickCtx, agentId: string, usage: { tokens: number; costUsd: number }): void {
  if (!usage.tokens && !usage.costUsd) return;
  const a = agent(ctx, agentId);
  a.metrics.tokensTotal += usage.tokens;
  a.metrics.costUsdTotal += usage.costUsd;
  ctx.d.counters.tokensToday += usage.tokens;
  ctx.d.counters.costTodayUsd += usage.costUsd;
  ctx.d.counters.costTotalUsd += usage.costUsd;
  const u = monthlyUsage(ctx.d, ctx.now);
  u.costUsd += usage.costUsd;
  u.tokens += usage.tokens;
}

export function fail(ctx: TickCtx, agentId: string, err: unknown): void {
  // Un canal sin conectar no es un fallo del agente: queda esperando la conexión
  if (err instanceof Error && err.name === "NotConnectedError") {
    agent(ctx, agentId).currentTask = `Esperando conexión: ${err.message}`;
    return;
  }
  agent(ctx, agentId).metrics.errorsTotal += 1;
  emit(ctx, { agentId, type: "error", message: err instanceof Error ? err.message : String(err) });
}

// ---------------------------------------------------------------- leads + locks

export function claim(ctx: TickCtx, lead: Lead, agentId: string, ttlTicks = 3): boolean {
  if (lead.lockedBy && lead.lockedBy !== agentId && (lead.lockUntilTick ?? -1) >= ctx.tick) return false;
  lead.lockedBy = agentId;
  lead.lockUntilTick = ctx.tick + ttlTicks;
  return true;
}

export function release(lead: Lead): void {
  lead.lockedBy = null;
  lead.lockUntilTick = null;
}

/** Leads disponibles (sin lock ajeno) en una etapa, ordenados por score. */
export function queue(ctx: TickCtx, agentId: string, filter: (l: Lead) => boolean, max: number): Lead[] {
  const out: Lead[] = [];
  // Un interesado entregado a una persona ya no lo toca ningún automatismo
  const candidates = ctx.d.leads.filter((l) => (!l.handoff || agentId === "handoff") && filter(l)).sort((a, b) => b.score - a.score);
  for (const l of candidates) {
    if (out.length >= max) break;
    if (claim(ctx, l, agentId)) out.push(l);
  }
  return out;
}

const FUNNEL_STEPS = new Set(["qualified", "contacted", "replied", "meeting", "won"]);

/** Cuenta un hito del embudo una sola vez por lead (reagendar o reactivar no infla las tasas). */
export function countFunnel(d: OfficeData, lead: Lead, step: FunnelStep): void {
  const key = `f_${step}`;
  if (lead.metadata[key]) return;
  // Embudo monótono: responder implica contacto y una reunión implica respuesta (p. ej. por teléfono o entrantes)
  if (step === "replied") countFunnel(d, lead, "contacted");
  if (step === "meeting") countFunnel(d, lead, "replied");
  lead.metadata[key] = true;
  d.counters.funnel[step] = (d.counters.funnel[step] ?? 0) + 1;
  if (step === "meeting") track(d, "meetings");
  if (step === "contacted" || step === "replied" || step === "meeting") {
    for (const [kind, k] of [["bySource", lead.source], ["bySector", lead.sector]] as const) {
      const map = d.counters[kind];
      map[k] ??= { contacted: 0, replied: 0, meeting: 0, won: 0, revenue: 0 };
      map[k]![step] += 1;
    }
  }
}

export function moveLead(ctx: TickCtx, lead: Lead, stage: Lead["stage"], agentId: string, detail?: string): void {
  const from = lead.stage;
  if (FUNNEL_STEPS.has(stage)) countFunnel(ctx.d, lead, stage as FunnelStep);
  lead.stage = stage;
  lead.updatedAt = ctx.now;
  if ((stage === "lost" || stage === "unsubscribed") && lead.touches > 0) learnOutcome(ctx, lead, 0);
  lead.history.push({ at: ctx.now, agentId, action: `${from} → ${stage}`, detail });
  if (lead.history.length > 40) lead.history.splice(0, lead.history.length - 40);
  emit(ctx, { agentId, type: "lead_moved", message: `${lead.company}: ${from} → ${stage}${detail ? ` (${detail})` : ""}`,
    payload: { leadId: lead.id, from, to: stage } });
}

/** Entrena la puntuación que aprende con el resultado de un lead contactado (una sola vez por lead). */
export function learnOutcome(ctx: TickCtx, lead: Lead, label: 0 | 1): void {
  if (lead.metadata.learned || lead.metadata.inbound) return;
  lead.metadata.learned = true;
  ctx.d.learning ??= emptyModel();
  const before = isReady(ctx.d.learning);
  train(ctx.d.learning, lead, label, ctx.now);
  if (!before && isReady(ctx.d.learning)) {
    emit(ctx, { agentId: "archivist", type: "learning",
      message: `La puntuación ya aprende de ${ctx.d.learning.n} resultados reales (${ctx.d.learning.positives} con interés)` });
  }
}

export function suppress(ctx: TickCtx, value: string | null): void {
  if (value && !ctx.d.suppression.includes(value.toLowerCase())) ctx.d.suppression.push(value.toLowerCase());
}

export function isSuppressed(d: Readonly<OfficeData>, lead: Pick<Lead, "email" | "phone">): boolean {
  const s = new Set(d.suppression);
  const domain = lead.email ? "@" + lead.email.split("@")[1] : null;
  return Boolean((lead.email && s.has(lead.email.toLowerCase())) || (domain && s.has(domain)) || (lead.phone && s.has(lead.phone)));
}

// ---------------------------------------------------------------- decisiones

export interface NewDecision {
  agentId: string;
  kind: Decision["kind"];
  title: string;
  context: string;
  risk: Risk;
  options: DecisionOption[];
  /** Evita duplicar una decisión pendiente equivalente. */
  dedupeKey?: string;
}

/** Crea una decisión. Si ya hay una pendiente con la misma `dedupeKey`, devuelve esa (no duplica). */
export function createDecision(ctx: TickCtx, input: NewDecision): Decision {
  if (input.dedupeKey) {
    const existing = ctx.d.decisions.find((x) => x.status === "pending" && x.id.endsWith(`:${input.dedupeKey}`));
    if (existing) return existing;
  }
  const dec: Decision = {
    id: `${uid("dec")}${input.dedupeKey ? `:${input.dedupeKey}` : ""}`,
    agentId: input.agentId, kind: input.kind, title: input.title, context: input.context, options: input.options,
    risk: input.risk, status: "pending", createdTick: ctx.tick, createdAt: ctx.now, resolution: null,
  };
  ctx.d.decisions.push(dec);
  emit(ctx, { agentId: input.agentId, type: "decision_created", message: `Decisión: ${input.title}`, payload: { decisionId: dec.id, risk: input.risk } });
  return dec;
}

export function pauseAgent(d: OfficeData, agentId: string, by: NonNullable<Agent["pausedBy"]>, reason: string): void {
  const a = d.agents.find((x) => x.id === agentId);
  if (!a) return;
  a.pausedBy = by;
  a.pausedReason = reason;
  a.status = "paused";
}

export function resumeAgent(d: OfficeData, agentId: string): void {
  const a = d.agents.find((x) => x.id === agentId);
  if (!a) return;
  a.pausedBy = null;
  a.pausedReason = null;
  // Al reanudar el envío, la salud del canal se vuelve a medir desde cero: si no, los rebotes
  // antiguos de la ventana volverían a pausarlo en el siguiente tick.
  if (agentId === "sequencer") d.counters.healthResetTick = d.counters.tick;
}

// ---------------------------------------------------------------- tiempo

/**
 * ¿Ha pasado el plazo? En simulación se mide en ticks; en modo real, en horas reales
 * (un seguimiento a las 72 h no puede depender de lo rápido que gire el motor).
 */
export function waited(ctx: TickCtx, since: { tick: number | null | undefined; at: string | null | undefined },
  simTicks: number, liveHours: number): boolean {
  if (ctx.mode === "simulation") return since.tick == null || ctx.tick - since.tick >= simTicks;
  if (!since.at) return since.tick == null;
  return Date.parse(ctx.now) - Date.parse(since.at) >= liveHours * 3_600_000;
}

/** Día lógico: "sim-N" en simulación (cada simTicksPerDay ticks) o la fecha de Madrid en modo real. */
export function dayKey(d: Pick<OfficeData, "policy">, tick: number, mode: "simulation" | "live", now: string): string {
  if (mode === "simulation") return `sim-${Math.floor(tick / Math.max(1, d.policy.simTicksPerDay))}`;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date(now));
}

/** Enfriamiento de alertas: true si la alerta `key` no se emitió en los últimos `ticks`. Si es true, la marca. */
export function cooldown(ctx: TickCtx, key: string, ticks: number): boolean {
  const last = ctx.d.counters.cooldowns[key];
  if (last !== undefined && ctx.tick - last < ticks) return false;
  ctx.d.counters.cooldowns[key] = ctx.tick;
  return true;
}
