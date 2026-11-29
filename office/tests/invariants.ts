// Invariantes que el estado de la oficina debe cumplir SIEMPRE, tras cualquier número de ticks.
import type { OfficeData } from "@/domain/types";

export function checkInvariants(d: OfficeData, opts: { stuckTicks?: number } = {}): string[] {
  const errs: string[] = [];
  const tick = d.counters.tick;
  const stuck = opts.stuckTicks ?? 120;

  // Contadores
  if (d.counters.sentToday < 0 || d.counters.costTodayUsd < 0) errs.push("contadores negativos");
  if (d.counters.sentToday > d.policy.dailySendCap) errs.push(`sentToday ${d.counters.sentToday} > cuota ${d.policy.dailySendCap}`);

  // Agentes
  for (const a of d.agents) {
    if (a.pausedBy && a.status !== "paused") errs.push(`${a.id} pausado pero estado ${a.status}`);
    if (!a.pausedBy && a.status === "paused") errs.push(`${a.id} en estado paused sin pausedBy`);
    if (a.capacity < 1) errs.push(`${a.id} capacidad < 1`);
  }

  // Decisiones
  const pendingKeys = new Map<string, number>();
  for (const x of d.decisions) {
    if (x.status === "resolved" && !x.resolution) errs.push(`decisión ${x.id} resuelta sin resolución`);
    if (x.resolution?.by === "autonomy" && x.risk === "critical") errs.push(`decisión crítica ${x.id} resuelta por autonomía`);
    if (x.status === "pending") {
      const key = x.id.includes(":") ? x.id.slice(x.id.indexOf(":") + 1) : x.id;
      pendingKeys.set(key, (pendingKeys.get(key) ?? 0) + 1);
    }
    if (x.resolution && !x.options.some((o) => o.id === x.resolution!.optionId)) errs.push(`decisión ${x.id} con opción inexistente`);
  }
  for (const [k, n] of pendingKeys) if (n > 1) errs.push(`decisión pendiente duplicada: ${k} ×${n}`);

  // Agentes que atienden la etapa "replied": si están (o estuvieron hace poco) en pausa, esperar no es un atasco
  const RESPONSIBLE = ["caller", "scheduler", "objection_handler", "messenger"];
  const pausedRecently = d.agents.some((a) => RESPONSIBLE.includes(a.id) && a.pausedBy)
    || d.events.some((e) => e.type === "status_change" && RESPONSIBLE.includes(e.agentId) && tick - e.tick < 40);

  // Leads
  const ids = new Set<string>();
  const emails = new Map<string, number>();
  for (const l of d.leads) {
    if (ids.has(l.id)) errs.push(`lead duplicado ${l.id}`);
    ids.add(l.id);
    if (l.email) emails.set(l.email.toLowerCase(), (emails.get(l.email.toLowerCase()) ?? 0) + 1);
    if (l.score < 0 || l.score > 100) errs.push(`score fuera de rango ${l.id}`);
    // 3 toques de secuencia + como mucho 1 de reactivación
    if (l.touches > (l.metadata.reactivated ? 4 : 3)) errs.push(`${l.company}: ${l.touches} toques`);
    if (l.metadata.reactivated && !l.metadata.softLost) errs.push(`${l.company}: reactivado sin ser pérdida blanda`);
    if (l.stage === "won" && !l.deal) errs.push(`${l.company}: ganado sin acuerdo registrado`);
    if (l.lockedBy && (l.lockUntilTick ?? -1) < tick - 1) errs.push(`lock caducado sin liberar en ${l.id}`);
    if (["contacted", "replied", "meeting", "won"].includes(l.stage) && !l.email && !l.phone) errs.push(`${l.id} en ${l.stage} sin canal`);
    // Leads "vivos" que nadie atiende: replied sin ruta de salida durante demasiado tiempo
    const lastMove = l.history.at(-1)?.at;
    if (l.stage === "replied" && lastMove) {
      const movedTick = d.events.findLast?.((e) => e.payload?.leadId === l.id && e.type === "lead_moved")?.tick;
      const waitingDecision = typeof l.metadata.objectionDecision === "string"
        && d.decisions.some((x) => x.id === l.metadata.objectionDecision && x.status === "pending");
      if (movedTick !== undefined && tick - movedTick > stuck && !waitingDecision && !pausedRecently) errs.push(`lead atascado en replied: ${l.company} desde tick ${movedTick}`);
    }
    if (typeof l.metadata.objectionDecision === "string" && !d.decisions.some((x) => x.id === l.metadata.objectionDecision)) {
      errs.push(`lead ${l.company} espera una decisión inexistente (${l.metadata.objectionDecision})`);
    }
  }
  for (const [e, n] of emails) if (n > 1) errs.push(`email duplicado en el Vault: ${e} ×${n}`);

  // Nadie suprimido recibe emails después de su supresión
  const suppressedAt = new Map<string, number>();
  for (const e of d.events) {
    const lead = d.leads.find((l) => l.id === e.payload?.leadId);
    if (!lead?.email) continue;
    if (e.type === "email_bounced" || e.type === "spam_complaint") suppressedAt.set(lead.email, e.tick);
    if (e.type === "email_sent" && suppressedAt.has(lead.email) && e.tick > suppressedAt.get(lead.email)!) {
      errs.push(`email enviado a suprimido ${lead.email} en tick ${e.tick}`);
    }
  }

  // Experimentos
  for (const x of d.experiments) {
    if (x.status === "decided" && x.winnerId && !x.variants.some((v) => v.id === x.winnerId)) errs.push(`experimento ${x.id} con ganadora inexistente`);
    for (const v of x.variants) if (v.replies > v.sent + 5) errs.push(`variante ${v.label} con más respuestas que envíos`);
  }
  if (d.experiments.filter((x) => x.status === "running").length > 1) errs.push("más de un experimento en curso");

  // Eventos en orden
  for (let i = 1; i < d.events.length; i++) if (d.events[i]!.tick < d.events[i - 1]!.tick) { errs.push("eventos desordenados"); break; }
  return errs;
}
