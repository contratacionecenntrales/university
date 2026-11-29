import type { Connectors } from "@/connectors/types";
import type { Agent, AgentEvent, Decision, DecisionOption, Lead, OfficeData, Risk } from "@/domain/types";
import { type Rng, uid } from "@/lib/sim";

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
}

export function fail(ctx: TickCtx, agentId: string, err: unknown): void {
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
  const candidates = ctx.d.leads.filter(filter).sort((a, b) => b.score - a.score);
  for (const l of candidates) {
    if (out.length >= max) break;
    if (claim(ctx, l, agentId)) out.push(l);
  }
  return out;
}

export function moveLead(ctx: TickCtx, lead: Lead, stage: Lead["stage"], agentId: string, detail?: string): void {
  const from = lead.stage;
  lead.stage = stage;
  lead.updatedAt = ctx.now;
  lead.history.push({ at: ctx.now, agentId, action: `${from} → ${stage}`, detail });
  if (lead.history.length > 40) lead.history.splice(0, lead.history.length - 40);
  emit(ctx, { agentId, type: "lead_moved", message: `${lead.company}: ${from} → ${stage}${detail ? ` (${detail})` : ""}`,
    payload: { leadId: lead.id, from, to: stage } });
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

export function createDecision(ctx: TickCtx, input: NewDecision): Decision | null {
  if (input.dedupeKey && ctx.d.decisions.some((x) => x.status === "pending" && x.id.endsWith(`:${input.dedupeKey}`))) return null;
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
}
