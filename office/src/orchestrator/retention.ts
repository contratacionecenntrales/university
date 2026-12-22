// Fase 3 · Retención y ventas extra. Las señales reales de cada cliente (uso, NPS, impagos, incidencias)
// llegan por webhook y mueven su salud. Cada día se calcula el riesgo de baja con motivos explicables
// (antes de que la salud se hunda) y se detecta el momento justo para proponer la ampliación.
// En modo real nada se da por hecho: se crea una tarea para una persona y se registra lo que pasó.
import type { ClientRecord, OfficeData } from "@/domain/types";
import { OFFERS } from "@/domain/offers";

import { cooldown, createDecision, emit, type TickCtx } from "./context";
import { addUpsell } from "./money";

export type SignalKind = "usage" | "nps" | "payment_failed" | "ticket" | "login";
export interface ClientSignal { at: string; kind: SignalKind; value: number | null }
export interface ClientTask { id: string; kind: "success_call" | "upsell"; createdAt: string; reason: string; doneAt: string | null; result: string | null }

const clamp = (x: number) => Math.max(0, Math.min(100, Math.round(x)));
const DAY = 86_400_000;

/** Aplica una señal real a la salud del cliente. Devuelve el cambio de salud. */
export function applySignal(c: ClientRecord, s: ClientSignal): number {
  const before = c.health;
  c.signals = [...(c.signals ?? []), s].slice(-60);
  const v = s.value;
  switch (s.kind) {
    case "nps":
      if (v === null) break;
      c.nps = v;
      c.health = clamp(c.health + (v >= 9 ? 10 : v >= 7 ? 0 : -25));
      break;
    case "usage": // % del uso esperado (100 = lo previsto en su plan)
      if (v === null) break;
      c.usagePct = v;
      c.health = clamp(c.health * 0.6 + Math.min(100, v) * 0.4);
      break;
    case "payment_failed": c.health = clamp(c.health - 30); break;
    case "ticket": c.health = clamp(c.health - 10); break;
    case "login": c.health = clamp(c.health + 2); break;
  }
  return c.health - before;
}

export interface ChurnRisk { score: number; reasons: string[] }

/** Riesgo de baja 0..100 con motivos. Sube antes de que la salud caiga por debajo de 40. */
export function churnRisk(c: ClientRecord, now: string): ChurnRisk {
  const reasons: string[] = [];
  let score = 100 - c.health;
  const hist = c.healthHistory ?? [];
  const weekAgo = hist.length >= 7 ? hist[hist.length - 7] : hist[0];
  if (weekAgo !== undefined && weekAgo - c.health >= 15) { score += 20; reasons.push(`Ha caído ${weekAgo - c.health} puntos en una semana`); }
  if (c.health < 40) reasons.push(`Salud ${c.health}/100`);
  const t = new Date(now).getTime();
  const recent = (c.signals ?? []).filter((s) => t - new Date(s.at).getTime() <= 30 * DAY);
  if (recent.some((s) => s.kind === "payment_failed")) { score += 25; reasons.push("Pago fallido este mes"); }
  if (c.nps !== undefined && c.nps !== null && c.nps <= 6) { score += 15; reasons.push(`NPS ${c.nps} (detractor)`); }
  if (recent.filter((s) => s.kind === "ticket").length >= 2) { score += 10; reasons.push("Varias incidencias este mes"); }
  if (typeof c.usagePct === "number" && c.usagePct < 40) { score += 15; reasons.push(`Usa solo el ${c.usagePct} % de lo previsto`); }
  const last = c.signals?.at(-1)?.at;
  if (last && t - new Date(last).getTime() > 14 * DAY) { score += 15; reasons.push(`Sin actividad desde hace ${Math.floor((t - new Date(last).getTime()) / DAY)} días`); }
  if (c.fitScore < 70) { score += 5; reasons.push("Encaje bajo con el cliente ideal"); }
  if (c.daysActive >= 20 && c.daysActive <= 45 && score >= 40) reasons.push("Está en los primeros 45 días, el momento con más bajas");
  return { score: clamp(score), reasons };
}

/** ¿Es el momento de proponer la ampliación? Contento, con recorrido, usando mucho y sin oferta reciente. */
export function upsellMoment(d: Readonly<OfficeData>, c: ClientRecord, now: string): string | null {
  if (c.status !== "active" || c.daysActive < 21 || c.health < 75) return null;
  if ((c.upsells ?? []).includes(OFFERS.upsell.id)) return null;
  const lead = d.leads.find((l) => l.id === c.leadId);
  if (lead?.deal?.upsells.includes(OFFERS.upsell.id)) return null;
  if (c.upsellOfferedAt && new Date(now).getTime() - new Date(c.upsellOfferedAt).getTime() < 60 * DAY) return null;
  if (churnRisk(c, now).score >= 30) return null;
  if (typeof c.usagePct === "number" && c.usagePct >= 85) return `Usa el ${c.usagePct} % de su plan: se le queda corto`;
  if (typeof c.nps === "number" && c.nps >= 9) return `Promotor (NPS ${c.nps})`;
  if (c.testimonial) return "Nos ha dado un testimonio: está contento";
  return null;
}

let seq = 0;
const taskId = () => `task_${Date.now().toString(36)}${(seq++).toString(36)}`;

export function addTask(c: ClientRecord, kind: ClientTask["kind"], reason: string, now: string): ClientTask {
  const open = (c.tasks ?? []).find((t) => t.kind === kind && !t.doneAt);
  if (open) return open;
  const t: ClientTask = { id: taskId(), kind, createdAt: now, reason, doneAt: null, result: null };
  c.tasks = [...(c.tasks ?? []), t].slice(-20);
  if (kind === "upsell") c.upsellOfferedAt = now;
  return t;
}

/** Cierra una tarea con su resultado real. Una ampliación vendida suma caja; una llamada de éxito recupera salud. */
export function completeTask(d: OfficeData, c: ClientRecord, id: string, result: "done" | "sold" | "declined" | "no_answer", now: string): void {
  const t = (c.tasks ?? []).find((x) => x.id === id && !x.doneAt);
  if (!t) throw new Error("Tarea no encontrada o ya cerrada");
  t.doneAt = now; t.result = result;
  if (t.kind === "success_call" && result === "done") { c.health = clamp(Math.max(c.health, 70)); d.counters.money.saved += 1; }
  if (t.kind === "upsell" && result === "sold") {
    const lead = d.leads.find((l) => l.id === c.leadId);
    if (!lead || !addUpsell(d, lead)) {
      // Lead archivado: se suma directamente
      const u = OFFERS.upsell, m = d.counters.money;
      m.upsells += 1; m.cash += u.setup; m.setupGross += u.setup - u.setupCost; m.ltgp += u.setup - u.setupCost;
    }
    c.upsells = [...(c.upsells ?? []), OFFERS.upsell.id];
  }
}

/** Rutina diaria (ambos modos): historial de salud, riesgo de baja y momento de ampliación. */
export function runRetention(ctx: TickCtx): void {
  const { d } = ctx;
  for (const c of d.clients) {
    if (c.status !== "active") continue;
    c.healthHistory = [...(c.healthHistory ?? []), c.health].slice(-30);
    const r = churnRisk(c, ctx.now);
    if (r.score >= 60 && cooldown(ctx, `risk-${c.id}`, d.policy.simTicksPerDay * 10)) {
      if (ctx.mode === "simulation") {
        createDecision(ctx, {
          agentId: "closer", kind: "decide", risk: "low", dedupeKey: `risk-${c.id}`,
          title: `Cliente en riesgo: ${c.company}`,
          context: `Riesgo de baja ${r.score}/100. ${r.reasons.join(". ")}. Cuota ${c.monthly} €/mes. Una llamada de éxito a tiempo evita la baja.`,
          options: [
            { id: "save", label: "Llamada de éxito", description: "Revisar resultados y resolver dudas", recommended: true, action: { type: "save_client", clientId: c.id } },
            { id: "let", label: "Dejarlo estar", description: "Sin acción", action: { type: "noop" } },
          ],
        });
      } else {
        // Modo real: nadie «salva» a un cliente sin llamarle. Se crea la tarea y se avisa.
        addTask(c, "success_call", `Riesgo ${r.score}/100: ${r.reasons.join(". ")}`, ctx.now);
        emit(ctx, { agentId: "closer", type: "anomaly", message: `⚠️ ${c.company}: riesgo de baja ${r.score}/100 · llamada de éxito pendiente` });
      }
    }
    const why = upsellMoment(d, c, ctx.now);
    if (why) {
      const t = addTask(c, "upsell", `${why}. Proponer ${OFFERS.upsell.name} (${OFFERS.upsell.setup} €).`, ctx.now);
      emit(ctx, { agentId: "closer", type: "task", message: `💡 Momento de ampliar: ${c.company} (${why})` });
      // En la demo el Cierre hace la llamada; en modo real la hace una persona y apunta el resultado
      if (ctx.mode === "simulation") completeTask(d, c, t.id, ctx.rng.chance(0.35) ? "sold" : "declined", ctx.now);
    }
  }
}

export interface RetentionView {
  signalsConnected: boolean;
  atRisk: { id: string; company: string; health: number; score: number; reasons: string[] }[];
  tasks: { clientId: string; company: string; task: ClientTask }[];
  upsellsSold: number;
}

export function retentionView(d: Readonly<OfficeData>, now: string): RetentionView {
  const active = d.clients.filter((c) => c.status === "active");
  return {
    signalsConnected: active.some((c) => (c.signals?.length ?? 0) > 0),
    atRisk: active.map((c) => ({ id: c.id, company: c.company, health: c.health, ...churnRisk(c, now) }))
      .filter((x) => x.score >= 50).sort((a, b) => b.score - a.score).slice(0, 10),
    tasks: active.flatMap((c) => (c.tasks ?? []).filter((t) => !t.doneAt).map((task) => ({ clientId: c.id, company: c.company, task }))).slice(0, 20),
    upsellsSold: d.counters.money.upsells,
  };
}
