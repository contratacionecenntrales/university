// Autonomy Engine: políticas que permiten operar sin presencia humana constante.
import { RISK_ORDER, type LeadStage } from "@/domain/types";

import { dayKey, emit, resumeAgent, type TickCtx } from "./context";
import { resolveDecision } from "./decisions";
import { runGoalDirector } from "./goals";
import { runRetention } from "./retention";
import { onNewDay } from "./growth";
import { usage } from "./usage";
import { uid } from "@/lib/sim";

const SPENDING_AGENTS = ["copywriter", "sequencer", "messenger", "caller", "enricher", "prospector"];
const TERMINAL = new Set<LeadStage>(["won", "lost", "disqualified", "unsubscribed"]);

/** Ids archivados pendientes de que el adaptador los mueva (Postgres). Ligado a cada estado, no global. */
const pendingArchive = new WeakMap<object, string[]>();
export function takeArchived(d: object): string[] {
  const ids = pendingArchive.get(d) ?? [];
  pendingArchive.delete(d);
  return ids;
}

export function runAutonomy(ctx: TickCtx): void {
  const { d } = ctx;
  const p = d.policy;

  // 1) Cambio de día: contadores diarios y reanudación de pausas por presupuesto
  const today = dayKey(d, ctx.tick, ctx.mode, ctx.now);
  if (d.counters.day !== today) {
    d.counters.day = today;
    d.counters.sentToday = 0;
    d.counters.costTodayUsd = 0;
    d.counters.tokensToday = 0;
    for (const a of d.agents) if (a.pausedBy === "autonomy" && a.pausedReason?.startsWith("Presupuesto")) resumeAgent(d, a.id);
    // Las alertas "una vez al día" de días anteriores ya no sirven
    for (const k of Object.keys(d.counters.cooldowns)) if (k.startsWith("budget-")) delete d.counters.cooldowns[k];
    emit(ctx, { agentId: "director", type: "system", message: `Nuevo día (${today}): contadores diarios reiniciados` });
    onNewDay(ctx);
    runRetention(ctx);
    runGoalDirector(ctx);
  }

  // 2) Tope de presupuesto: pausa a los agentes que generan coste
  if (d.counters.costTodayUsd >= p.dailyBudgetUsd) {
    for (const id of SPENDING_AGENTS) {
      const a = d.agents.find((x) => x.id === id);
      if (a && !a.pausedBy) {
        a.pausedBy = "autonomy";
        a.pausedReason = `Presupuesto diario agotado (${p.dailyBudgetUsd} $)`;
      }
    }
  }

  // 2b) Límite mensual de IA del plan (solo con la IA incluida de la plataforma): aviso al 80 %, pausa al 100 %
  const cap = ctx.limits?.monthlyCostUsd ?? null;
  const u = usage(d, ctx.now);
  const CAP_REASON = "Límite mensual de IA del plan";
  if (cap !== null && cap > 0) {
    if (!u.warned80 && u.costUsd >= cap * 0.8 && u.costUsd < cap) {
      u.warned80 = true;
      emit(ctx, { agentId: "director", type: "anomaly", message: `Uso de IA al ${Math.round((u.costUsd / cap) * 100)} % del límite mensual del plan (${cap} $)` });
      d.jarvis.messages.push({ id: uid("jmsg"), role: "jarvis", text: `Aviso: este mes habéis usado el ${Math.round((u.costUsd / cap) * 100)} % de la IA incluida en el plan. Al llegar al 100 % pausaré a los agentes que generan coste hasta el mes que viene o hasta que amplíes el plan.`, at: ctx.now });
    }
    if (u.costUsd >= cap) {
      if (!u.capped) emit(ctx, { agentId: "director", type: "anomaly", message: `${CAP_REASON} alcanzado (${cap} $): agentes de coste en pausa` });
      u.capped = true;
      for (const id of SPENDING_AGENTS) {
        const a = d.agents.find((x) => x.id === id);
        if (a && !a.pausedBy) { a.pausedBy = "autonomy"; a.pausedReason = `${CAP_REASON} (${cap} $): amplía el plan o espera al mes que viene`; }
      }
    }
  }
  // Mes nuevo o plan ampliado: se reanudan los agentes pausados por el límite mensual
  if ((cap === null || u.costUsd < cap) && d.agents.some((a) => a.pausedBy === "autonomy" && a.pausedReason?.startsWith(CAP_REASON))) {
    u.capped = false;
    for (const a of d.agents) if (a.pausedBy === "autonomy" && a.pausedReason?.startsWith(CAP_REASON)) resumeAgent(d, a.id);
  }

  // 3) Auto-resolución de decisiones de bajo riesgo tras el periodo de gracia
  const maxRisk = RISK_ORDER[p.autoResolveMaxRisk];
  for (const dec of d.decisions) {
    if (dec.status !== "pending" || dec.risk === "critical") continue;
    if (RISK_ORDER[dec.risk] > maxRisk) continue;
    if (ctx.tick - dec.createdTick < p.autoResolveAfterTicks) continue;
    const opt = dec.options.find((o) => o.recommended) ?? dec.options[0];
    if (!opt) continue;
    resolveDecision(d, dec.id, opt.id, "autonomy", `Política: riesgo ${dec.risk} ≤ ${p.autoResolveMaxRisk}, sin respuesta humana en ${p.autoResolveAfterTicks} ticks`, ctx.now);
  }

  // 4) Archivado de leads cerrados (la lista de supresión se conserva siempre)
  if (ctx.tick % 20 === 0 && d.leads.length > p.maxActiveLeads) {
    const closed = d.leads.filter((l) => TERMINAL.has(l.stage) && !l.lockedBy).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.createdAt.localeCompare(b.createdAt));
    const excess = d.leads.length - Math.floor(p.maxActiveLeads * 0.9);
    const out = new Set(closed.slice(0, Math.max(0, excess)).map((l) => l.id));
    if (out.size) {
      for (const l of d.leads) if (out.has(l.id)) d.counters.archived[l.stage] = (d.counters.archived[l.stage] ?? 0) + 1;
      d.leads = d.leads.filter((l) => !out.has(l.id));
      pendingArchive.set(d, [...(pendingArchive.get(d) ?? []), ...out]);
      emit(ctx, { agentId: "archivist", type: "system", message: `${out.size} leads cerrados archivados (activos: ${d.leads.length})` });
    }
  }

  // 5) Poda: se conservan todas las pendientes y las 300 resueltas más recientes (la auditoría completa queda en eventos)
  const resolved = d.decisions.filter((x) => x.status === "resolved");
  if (resolved.length > 300) {
    const drop = new Set(resolved.slice(0, resolved.length - 300).map((x) => x.id));
    d.decisions = d.decisions.filter((x) => !drop.has(x.id));
  }
}
