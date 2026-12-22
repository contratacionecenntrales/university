// Resolución de decisiones (humana o automática) y ejecución de su acción.
import { addEntry, upsertByTitle } from "@/brain/shared-brain";
import { buildAgents } from "@/domain/catalog";
import type { Decision, DecisionAction, OfficeData } from "@/domain/types";
import { uid } from "@/lib/sim";

import { resumeAgent } from "./context";
import { closeDeal } from "./money";

export class DecisionError extends Error {
  // Se identifica por nombre: Next.js puede cargar este módulo en varios paquetes (instanceof no es fiable entre ellos)
  override name = "DecisionError";
}

export function resolveDecision(
  d: OfficeData, decisionId: string, optionId: string, by: "human" | "autonomy", note = "",
  now = new Date().toISOString(),
): Decision {
  const dec = d.decisions.find((x) => x.id === decisionId);
  if (!dec) throw new DecisionError("Decisión no encontrada");
  if (dec.status !== "pending") throw new DecisionError("La decisión ya está resuelta");
  const opt = dec.options.find((o) => o.id === optionId);
  if (!opt) throw new DecisionError("Opción no válida");
  if (by === "autonomy" && dec.risk === "critical") throw new DecisionError("Las decisiones críticas requieren humano");

  dec.status = "resolved";
  dec.resolution = { optionId, by, note, at: now };
  execute(d, opt.action, dec, now);

  // Leads que esperaban esta decisión
  for (const lead of d.leads) {
    if (lead.metadata.objectionDecision === dec.id) {
      delete lead.metadata.objectionDecision;
      if (opt.action.type !== "add_brain_entry") {
        delete lead.metadata.objection;
        lead.stage = "lost";
        lead.history.push({ at: now, agentId: dec.agentId, action: "replied → lost", detail: "objeción descartada" });
      }
      lead.updatedAt = now;
    }
  }

  d.events.push({
    id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId: dec.agentId, type: "decision_resolved",
    message: `${by === "human" ? "Humano" : "Autonomía"} resolvió «${dec.title}»: ${opt.label}`,
    payload: { decisionId: dec.id, optionId, by },
  });
  return dec;
}

function execute(d: OfficeData, action: DecisionAction, dec: Decision, now: string): void {
  switch (action.type) {
    case "meta_ads_create":
      return; // la creación (asíncrona, en Meta) la ejecuta el motor antes de dar la decisión por resuelta
    case "noop":
      return;
    case "resume_agent": {
      resumeAgent(d, action.agentId);
      const a = d.agents.find((x) => x.id === action.agentId);
      const base = buildAgents(now).find((x) => x.id === action.agentId)?.capacity ?? a?.capacity ?? 1;
      if (a) a.capacity = action.volumePct ? Math.max(1, Math.round((base * action.volumePct) / 100)) : base;
      return;
    }
    case "keep_paused": {
      const a = d.agents.find((x) => x.id === action.agentId);
      if (a) { a.pausedBy = "human"; a.pausedReason = `Mantener pausado (${dec.title})`; }
      return;
    }
    case "select_variant": {
      const exp = d.experiments.find((e) => e.id === action.experimentId);
      if (!exp) return;
      exp.status = "decided";
      exp.winnerId = action.variantId;
      const w = exp.variants.find((v) => v.id === action.variantId);
      if (w) {
        upsertByTitle(d, {
          category: "learning", priority: 3, title: `Ganadora ${exp.name}`, tags: ["ab", "email"],
          content: `"${w.subject}" (ángulo ${w.angle}): ${w.replies}/${w.sent} respuestas.`,
        }, "ab_tester", now);
        const ab = d.agents.find((a) => a.id === "ab_tester");
        if (ab) ab.learningUntilTick = d.counters.tick + 3;
      }
      return;
    }
    case "extend_experiment": {
      // Se sigue midiendo hasta duplicar la muestra total actual: evita volver a preguntar en el tick siguiente.
      const exp = d.experiments.find((e) => e.id === action.experimentId);
      if (exp) exp.reviewAfterSent = exp.variants.reduce((n, v) => n + v.sent, 0) * 2;
      return;
    }
    case "add_brain_entry":
      addEntry(d, { ...action.entry }, dec.agentId, now);
      return;
    case "approve_lead_offer": {
      const lead = d.leads.find((l) => l.id === action.leadId);
      if (!lead) return;
      if (action.approved) {
        closeDeal(d, lead, now, { discountPct: 10 });
        lead.stage = "won";
        lead.metadata.crmPending = "won"; // el motor lo notifica al CRM tras resolver
        lead.history.push({ at: now, agentId: "closer", action: "meeting → won", detail: "descuento aprobado por humano" });
      } else {
        lead.metadata.offerDecision = null;
        delete lead.metadata.offerDecision;
        lead.metadata.offerAsked = true;
      }
      lead.updatedAt = now;
      return;
    }
    case "set_tick_ms":
      d.policy.tickMs = Math.max(250, action.tickMs);
      return;
    case "set_engine_spend": {
      d.policy.acquisition.monthlySpendEur = { ...d.policy.acquisition.monthlySpendEur, [action.engine]: Math.max(0, action.monthlyEur) };
      return;
    }
    case "set_source_active": {
      const s = d.sources.find((x) => x.id === action.sourceId);
      if (s) s.active = action.active;
      return;
    }
    case "set_capacity": {
      const a = d.agents.find((x) => x.id === action.agentId);
      if (a) a.capacity = Math.max(1, Math.min(20, action.capacity));
      return;
    }
    case "save_client": {
      // Llamada de éxito: el cliente vuelve a estar contento
      const c = d.clients.find((x) => x.id === action.clientId);
      if (c && c.status === "active") { c.health = 80; d.counters.money.saved += 1; }
      return;
    }
    case "select_offer_variant": {
      const t = d.counters.offerTest;
      if (t && t.variants.some((v) => v.id === action.variantId)) { t.status = "decided"; t.winnerId = action.variantId; }
      return;
    }
    case "new_experiment": {
      for (const e of d.experiments) if (e.status === "running") e.status = "decided";
      return; // el Copywriter crea uno nuevo en el siguiente tick
    }
  }
}
