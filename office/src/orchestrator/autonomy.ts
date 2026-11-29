// Autonomy Engine: políticas que permiten operar sin presencia humana constante.
import { RISK_ORDER } from "@/domain/types";

import { emit, resumeAgent, type TickCtx } from "./context";
import { resolveDecision } from "./decisions";

const SPENDING_AGENTS = ["copywriter", "sequencer", "messenger", "caller", "enricher", "prospector"];

export function runAutonomy(ctx: TickCtx): void {
  const { d } = ctx;
  const p = d.policy;

  // 1) Cambio de día: contadores diarios y reanudación de pausas por presupuesto
  const today = ctx.now.slice(0, 10);
  if (d.counters.day !== today) {
    d.counters.day = today;
    d.counters.sentToday = 0;
    d.counters.costTodayUsd = 0;
    d.counters.tokensToday = 0;
    for (const a of d.agents) if (a.pausedBy === "autonomy" && a.pausedReason?.startsWith("Presupuesto")) resumeAgent(d, a.id);
    emit(ctx, { agentId: "director", type: "system", message: "Nuevo día: contadores diarios reiniciados" });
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
}
