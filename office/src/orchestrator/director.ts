// Director Agent: audita métricas, detecta anomalías, escribe aprendizajes y eleva decisiones.
import { upsertByTitle } from "@/brain/shared-brain";
import { DirectorSummary } from "@/agents/schemas";
import { channelHealth } from "@/agents/behaviors";
import { contextFor } from "@/brain/shared-brain";
import { buildAgents } from "@/domain/catalog";

import { agent, charge, cooldown, createDecision, emit, fail, waited, type TickCtx } from "./context";
import { findBottleneck, type Constraint } from "./economics";

const CONSTRAINTS: Constraint[] = ["volumen", "respuesta", "agendado", "asistencia", "cierre", "datos"];

/** Tasa de respuesta en una ventana de ticks [from, to). */
export function replyRate(ctx: Pick<TickCtx, "d">, from: number, to: number): { sent: number; replies: number; rate: number } {
  let sent = 0, replies = 0;
  for (const e of ctx.d.events) {
    if (e.tick < from || e.tick >= to) continue;
    if (e.type === "email_sent" && !e.payload?.followup) sent++;
    if (e.type === "reply") replies++;
  }
  return { sent, replies, rate: sent ? replies / sent : 0 };
}

export async function runDirector(ctx: TickCtx): Promise<void> {
  const id = "director";
  const me = agent(ctx, id);
  if (me.pausedBy) return;
  const p = ctx.d.policy;
  if (ctx.tick === 0 || ctx.tick % p.directorEveryTicks !== 0) return;
  me.currentTask = "Auditando métricas del equipo";
  ctx.work.set(id, (ctx.work.get(id) ?? 0) + 1);
  me.metrics.tasksTotal++;

  // 1) Caída de la tasa de respuesta (ventana actual vs anterior)
  const W = 30;
  const cur = replyRate(ctx, ctx.tick - W, ctx.tick + 1);
  const prev = replyRate(ctx, ctx.tick - 2 * W, ctx.tick - W);
  if (cur.sent >= 40 && prev.sent >= 40 && prev.rate > 0) {
    const drop = ((prev.rate - cur.rate) / prev.rate) * 100;
    // Enfriamiento: una vez avisado, no se repite durante 2 ventanas (aunque se elija "esperar").
    if (drop >= p.thresholds.replyRateDropPct && cooldown(ctx, "reply-drop", W * 2)) {
      me.metrics.kpiValue++;
      emit(ctx, { agentId: id, type: "anomaly", message: `Respuesta cae un ${drop.toFixed(0)}% (${(prev.rate * 100).toFixed(1)}% → ${(cur.rate * 100).toFixed(1)}%)` });
      createDecision(ctx, {
        agentId: id, kind: "decide", risk: "medium", dedupeKey: "reply-drop",
        title: `Caída de respuesta del ${drop.toFixed(0)}%`,
        context: `Últimos ${W} ticks: ${cur.replies}/${cur.sent}. Anteriores: ${prev.replies}/${prev.sent}. Posible fatiga del mensaje o segmento agotado.`,
        options: [
          { id: "newtest", label: "Nuevo test A/B", description: "Cerrar el experimento y pedir variantes nuevas al Copywriter", recommended: true, action: { type: "new_experiment" } },
          { id: "wait", label: "Esperar un ciclo más", description: "Puede ser ruido estadístico", action: { type: "noop" } },
        ],
      });
    }
  }

  // 2) Presupuesto diario: un aviso al 80% y otro al 100%, una sola vez por día
  const level = ctx.d.counters.costTodayUsd >= p.dailyBudgetUsd ? 100 : ctx.d.counters.costTodayUsd >= p.dailyBudgetUsd * 0.8 ? 80 : 0;
  if (level && p.dailyBudgetUsd > 0 && cooldown(ctx, `budget-${level}-${ctx.d.counters.day}`, Number.MAX_SAFE_INTEGER)) {
    me.metrics.kpiValue++;
    createDecision(ctx, {
      agentId: id, kind: "alert", risk: level === 100 ? "high" : "low", dedupeKey: "budget",
      title: `Gasto diario al ${Math.round((ctx.d.counters.costTodayUsd / p.dailyBudgetUsd) * 100)}% del presupuesto`,
      context: `Llevamos ${ctx.d.counters.costTodayUsd.toFixed(2)} $ de ${p.dailyBudgetUsd} $. Al 100% el Autonomy Engine pausa los agentes que generan coste.`,
      options: [
        { id: "slow", label: "Ralentizar ciclo ×2", description: "Menos ticks por minuto", recommended: true, action: { type: "set_tick_ms", tickMs: p.tickMs * 2 } },
        { id: "ok", label: "Entendido", description: "Mantener ritmo", action: { type: "noop" } },
      ],
    });
  }

  // 3) Fuentes de mala calidad (aunque el canal global aguante)
  for (const s of ctx.d.sources) {
    if (!s.active || s.sent < 25) continue;
    const br = (s.bounces / s.sent) * 100;
    if (br > p.thresholds.bounceRatePct * 2.5) {
      me.metrics.kpiValue++;
      const auto = p.autoPauseDegradedChannels;
      if (auto) s.active = false;
      emit(ctx, { agentId: id, type: "anomaly", message: `Fuente ${s.name} con ${br.toFixed(1)}% de rebote${auto ? " — desactivada" : ""}` });
      createDecision(ctx, {
        agentId: id, kind: auto ? "alert" : "decide", risk: "medium", dedupeKey: `source-${s.id}`,
        title: `${auto ? "Fuente desactivada" : "Desactivar fuente"}: ${s.name}`,
        context: `${s.bounces} rebotes en ${s.sent} envíos (${br.toFixed(1)}%). Umbral: ${p.thresholds.bounceRatePct}%.`,
        options: auto
          ? [{ id: "ok", label: "Mantener desactivada", description: "Recomendado", recommended: true, action: { type: "noop" } },
            { id: "on", label: "Reactivar", description: "Bajo tu responsabilidad", action: { type: "set_source_active", sourceId: s.id, active: true } }]
          : [{ id: "off", label: "Desactivar", description: "Dejar de captar de esta fuente", recommended: true, action: { type: "set_source_active", sourceId: s.id, active: false } },
            { id: "keep", label: "Mantener", description: "Seguir usándola", action: { type: "noop" } }],
      });
    }
  }

  // 4) Restaurar capacidad del secuenciador si el canal está sano
  const seq = agent(ctx, "sequencer");
  const base = buildAgents(ctx.now).find((a) => a.id === "sequencer")!.capacity;
  const h = channelHealth(ctx);
  if (!seq.pausedBy && seq.capacity < base && h.sent >= 30 && h.bounceRatePct < p.thresholds.bounceRatePct / 2) {
    seq.capacity = base;
    emit(ctx, { agentId: id, type: "task", message: "Canal email sano: volumen restaurado al 100%" });
  }

  // 5) Aprendizaje: mejor sector por reuniones
  const bySector = new Map<string, { contacted: number; meetings: number }>();
  for (const l of ctx.d.leads) {
    if (!l.touches && l.stage !== "meeting" && l.stage !== "won") continue;
    const s = bySector.get(l.sector) ?? { contacted: 0, meetings: 0 };
    s.contacted++;
    if (l.stage === "meeting" || l.stage === "won") s.meetings++;
    bySector.set(l.sector, s);
  }
  const best = [...bySector.entries()].filter(([, s]) => s.contacted >= 25).sort((a, b) => b[1].meetings / b[1].contacted - a[1].meetings / a[1].contacted)[0];
  if (best && best[1].meetings >= 3) {
    upsertByTitle(ctx.d, {
      category: "learning", priority: 4, title: "Sector con más reuniones", tags: ["director", best[0]],
      content: `${best[0]}: ${best[1].meetings} reuniones de ${best[1].contacted} contactados (${((best[1].meetings / best[1].contacted) * 100).toFixed(1)}%).`,
    }, id, ctx.now);
    me.learningUntilTick = ctx.tick + 2;
  }

  // 6) Cuello de botella (teoría de restricciones): se registra en el Shared Brain cuando cambia
  const bn = findBottleneck(ctx.d);
  if (bn.constraint !== "datos" && ctx.d.counters.cooldowns["bottleneck-last"] !== CONSTRAINTS.indexOf(bn.constraint)) {
    ctx.d.counters.cooldowns["bottleneck-last"] = CONSTRAINTS.indexOf(bn.constraint);
    upsertByTitle(ctx.d, { category: "learning", priority: 5, title: "Cuello de botella actual", tags: ["director", "negocio", bn.constraint],
      content: `${bn.title} (${bn.metric}). Prioridad: ${bn.advice[0]}` }, id, ctx.now);
    emit(ctx, { agentId: id, type: "learning", message: `Cuello de botella: ${bn.title} — ${bn.metric}` });
    me.learningUntilTick = ctx.tick + 2;
  }

  // 7) Speed to lead: si el equipo tarda en atender a quien responde, se avisa (enfriamiento largo)
  const m = ctx.d.counters.money;
  const avg = m.speedCount >= 10 ? m.speedSum / m.speedCount : 0;
  const slow = ctx.mode === "simulation" ? avg > 6 : avg > 60; // ticks / minutos
  if (slow && cooldown(ctx, "speed-to-lead", 200)) {
    createDecision(ctx, {
      agentId: id, kind: "decide", risk: "low", dedupeKey: "speed-to-lead",
      title: `Tardamos en atender a quien responde (${avg.toFixed(1)} ${ctx.mode === "simulation" ? "ciclos" : "min"} de media)`,
      context: "Cada minuto que pasa tras una respuesta baja la probabilidad de agendar. Más capacidad para la llamada de respuesta = más reuniones.",
      options: [
        { id: "more", label: "Duplicar capacidad de llamadas", description: "El agente de voz atiende el doble por ciclo", recommended: true, action: { type: "set_capacity", agentId: "caller", capacity: Math.max(4, agent(ctx, "caller").capacity * 2) } },
        { id: "ok", label: "Mantener", description: "Sin cambios", action: { type: "noop" } },
      ],
    });
  }

  // 8) Resumen con LLM: cada 10 ciclos en simulación; cada N horas en modo real (coste acotado)
  const summaryDue = ctx.mode === "simulation"
    ? (ctx.tick / p.directorEveryTicks) % 10 === 0
    : waited(ctx, { tick: null, at: ctx.d.counters.lastSummaryAt }, 0, p.timing.directorSummaryEveryHours);
  if (summaryDue) {
    ctx.d.counters.lastSummaryAt = ctx.now;
    try {
      const metrics = { reply: cur, meetings: ctx.d.leads.filter((l) => l.stage === "meeting").length, costToday: ctx.d.counters.costTodayUsd, health: h };
      const r = await ctx.connectors.llm.complete({
        system: `${me.systemPrompt}\n\n${contextFor(ctx.d, id)}`, prompt: `Métricas: ${JSON.stringify(metrics)}. Resume y propone aprendizajes.`,
        schema: DirectorSummary, schemaName: "DirectorSummary", effort: "medium", maxTokens: 2000,
      });
      charge(ctx, id, r);
      emit(ctx, { agentId: id, type: "learning", message: `${r.output.headline}: ${r.output.summary}` });
      for (const l of r.output.learnings) upsertByTitle(ctx.d, { category: "learning", priority: 2, title: l.slice(0, 80), content: l, tags: ["director"] }, id, ctx.now);
      me.learningUntilTick = ctx.tick + 2;
    } catch (e) { fail(ctx, id, e); }
  }
}
