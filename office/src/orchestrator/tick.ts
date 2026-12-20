// Un tick del sistema: agentes -> respuestas entrantes -> Director -> Autonomy Engine -> estados.
import { BEHAVIORS, RUN_ORDER, processReplies } from "@/agents/behaviors";
import type { Connectors } from "@/connectors/types";
import type { OfficeData } from "@/domain/types";
import { type Rng, uid } from "@/lib/sim";

import { runAutonomy } from "./autonomy";
import { type TickCtx, fail } from "./context";
import { runDirector } from "./director";

const RECENT = 30;

/** Canal que necesita cada agente para trabajar en un espacio real (si falta, espera en vez de simular). */
export const REQUIRES: Partial<Record<string, keyof Connectors>> = {
  prospector: "leadSource", enricher: "enrichment", copywriter: "llm", sequencer: "email",
  messenger: "whatsapp", caller: "voice", scheduler: "calendar",
  hook_researcher: "llm", intent_analyst: "llm", handoff: "llm",
};

export async function runTick(d: OfficeData, deps: { rng: Rng; connectors: Connectors; mode: "simulation" | "live"; now?: Date;
  limits?: TickCtx["limits"] }): Promise<TickCtx> {
  d.counters.tick += 1;
  const ctx: TickCtx = {
    d, tick: d.counters.tick, now: (deps.now ?? new Date()).toISOString(), rng: deps.rng,
    connectors: deps.connectors, mode: deps.mode, work: new Map(), limits: deps.limits,
  };

  // Libera locks caducados (un agente que falló a mitad no bloquea el lead para siempre)
  for (const l of d.leads) if (l.lockedBy && (l.lockUntilTick ?? 0) < ctx.tick) { l.lockedBy = null; l.lockUntilTick = null; }

  processReplies(ctx);

  for (const kind of RUN_ORDER) {
    const a = d.agents.find((x) => x.kind === kind);
    if (!a || a.pausedBy) continue;
    const need = REQUIRES[kind];
    if (deps.mode === "live" && need) {
      const st = deps.connectors[need].status();
      if (st.mode === "off") { a.currentTask = `Esperando conexión: ${st.label} (Ajustes → Conexiones)`; continue; }
    }
    try {
      await BEHAVIORS[kind](ctx, a.id);
    } catch (e) {
      fail(ctx, a.id, e);
    }
  }

  await runDirector(ctx);
  runAutonomy(ctx);
  updateStatuses(ctx);
  return ctx;
}

export function updateStatuses(ctx: TickCtx): void {
  const pending = new Set(ctx.d.decisions.filter((x) => x.status === "pending").map((x) => x.agentId));
  for (const a of ctx.d.agents) {
    const n = ctx.work.get(a.id) ?? 0;
    a.metrics.recent.push(n);
    if (a.metrics.recent.length > RECENT) a.metrics.recent.shift();
    const prev = a.status;
    a.status = a.pausedBy ? "paused"
      : pending.has(a.id) ? "needs_decision"
        : a.learningUntilTick >= ctx.tick ? "learning"
          : n > 0 ? "working" : "idle";
    if (a.status === "paused") a.currentTask = a.pausedReason;
    else if (a.status === "idle" && !ctx.work.has(a.id) && a.currentTask && !a.currentTask.startsWith("Esperando")) a.currentTask = null;
    a.lastHeartbeat = ctx.now;
    if (prev !== a.status && (a.status === "paused" || prev === "paused")) {
      ctx.d.events.push({ id: uid("ev"), tick: ctx.tick, timestamp: ctx.now, agentId: a.id, type: "status_change",
        message: `${a.name}: ${prev} → ${a.status}${a.pausedReason ? ` (${a.pausedReason})` : ""}` });
    }
  }
}
