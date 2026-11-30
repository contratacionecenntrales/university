// Rutinas diarias de crecimiento: cobros recurrentes, salud y bajas de clientes, testimonios
// como prueba social e informe semanal. Se ejecutan una vez por día lógico.
import { upsertByTitle } from "@/brain/shared-brain";
import type { WeeklyReport } from "@/domain/types";
import { uid } from "@/lib/sim";

import { cooldown, createDecision, emit, type TickCtx } from "./context";
import { findBottleneck } from "./economics";
import { churnClient, dayNumber } from "./money";

export function onNewDay(ctx: TickCtx): void {
  const { d } = ctx;
  const m = d.counters.money;
  const today = dayNumber(d);
  const sim = ctx.mode === "simulation";

  for (const c of d.clients) {
    if (c.status !== "active") continue;
    c.daysActive += 1;
    // Cobros recurrentes (en modo real llegan por webhook "payment"; aquí se simulan a diario)
    if (sim && c.monthly > 0 && (c.prepaidUntilDay === null || today > c.prepaidUntilDay)) {
      const daily = c.monthly / 30;
      m.recurringCash += daily;
      m.cash += daily;
    }
    if (!sim) continue; // en modo real la salud y las bajas las informa el CRM por webhook
    // Salud: se desgasta poco a poco; una llamada de éxito la recupera
    // Los clientes de peor encaje (score < 70) se desgastan más rápido: es la causa nº 1 de bajas
    c.health = Math.max(0, c.health - (c.fitScore < 70 ? ctx.rng.int(1, 6) : ctx.rng.int(0, 2)));
    // Baja "dura" aleatoria según la vida media esperada
    const hard = ctx.rng.chance(1 / (d.policy.economics.expectedLifetimeMonths * 30));
    if (c.health <= 0 || hard) {
      churnClient(d, c, c.guarantee && c.daysActive <= 30);
      emit(ctx, { agentId: "closer", type: "task", message: `Baja de cliente: ${c.company}${c.guarantee && c.daysActive <= 30 ? " (garantía: se devuelve la primera cuota)" : ""}` });
      continue;
    }
    if (c.health < 40 && cooldown(ctx, `risk-${c.id}`, d.policy.simTicksPerDay * 10)) {
      createDecision(ctx, {
        agentId: "closer", kind: "decide", risk: "low", dedupeKey: `risk-${c.id}`,
        title: `Cliente en riesgo: ${c.company}`,
        context: `Salud ${c.health}/100 tras ${c.daysActive} días. Cuota ${c.monthly} €/mes. Una llamada de éxito a tiempo evita la baja.`,
        options: [
          { id: "save", label: "Llamada de éxito", description: "Revisar resultados y resolver dudas", recommended: true, action: { type: "save_client", clientId: c.id } },
          { id: "let", label: "Dejarlo estar", description: "Sin acción", action: { type: "noop" } },
        ],
      });
    }
    // Testimonio: clientes contentos y con recorrido -> prueba social para todo el equipo
    if (d.policy.growth.testimonials && !c.testimonial && c.daysActive >= 5 && c.health >= 70 && ctx.rng.chance(0.4)) {
      c.testimonial = true;
      m.testimonials += 1;
      upsertByTitle(d, {
        category: "knowledge", priority: 3, title: `Caso de éxito: ${c.company}`, tags: ["testimonio", c.sector],
        content: `${c.company} (${c.sector}) lleva ${c.daysActive} días con nosotros y ya no pierde llamadas. Úsalo como prueba social con negocios de ${c.sector}.`,
        scope: ["copywriter", "sequencer", "closer", "caller"],
      }, "closer", ctx.now);
      emit(ctx, { agentId: "closer", type: "learning", message: `Nuevo testimonio: ${c.company} (${c.sector})` });
    }
  }

  // Informe semanal
  const w = d.counters.weekStart;
  w.days += 1;
  if (w.days >= 7) weeklyReport(ctx);
}

export function weeklyReport(ctx: TickCtx): WeeklyReport {
  const { d } = ctx;
  const m = d.counters.money;
  const w = d.counters.weekStart;
  const bn = findBottleneck(d);
  const top = (map: Record<string, { revenue: number; won: number; contacted: number }>, by: "revenue" | "rate") =>
    Object.entries(map).filter(([, s]) => (by === "rate" ? s.contacted >= 20 : s.revenue > 0))
      .sort((a, b) => (by === "revenue" ? b[1].revenue - a[1].revenue : b[1].won / b[1].contacted - a[1].won / a[1].contacted))[0]?.[0] ?? null;
  const eur = (n: number) => `${Math.round(n).toLocaleString("es-ES")} €`;
  const r: WeeklyReport = {
    id: uid("rep"), week: w.week + 1, tick: d.counters.tick, at: ctx.now,
    newClients: m.clients - w.clients, cash: Math.round(m.cash - w.cash), mrr: Math.round(m.mrr), mrrDelta: Math.round(m.mrr - w.mrr),
    churned: m.churned - w.churned, bottleneck: bn.title, topSource: top(d.counters.bySource, "revenue"), topSector: top(d.counters.bySector, "rate"), text: "",
  };
  r.text = `Informe de la semana ${r.week}: ${r.newClients === 1 ? "1 cliente nuevo" : `${r.newClients} clientes nuevos`}, ${eur(r.cash)} cobrados y MRR de ${eur(r.mrr)} ` +
    `(${r.mrrDelta >= 0 ? "+" : ""}${eur(r.mrrDelta)}). ${r.churned === 1 ? "1 baja. " : r.churned ? `${r.churned} bajas. ` : "Sin bajas. "}` +
    `${r.topSource ? `La fuente que más factura: ${r.topSource}. ` : ""}${r.topSector ? `El sector que mejor convierte: ${r.topSector}. ` : ""}` +
    `Cuello de botella: ${bn.title.toLowerCase()}. Prioridad para la próxima semana: ${bn.advice[0]}`;
  d.reports.push(r);
  if (d.reports.length > 12) d.reports.splice(0, d.reports.length - 12);
  d.counters.weekStart = { week: r.week, days: 0, clients: m.clients, cash: m.cash, mrr: m.mrr, churned: m.churned };
  d.jarvis.messages.push({ id: uid("jmsg"), role: "jarvis", text: `📊 ${r.text}`, at: ctx.now });
  emit(ctx, { agentId: "director", type: "learning", message: `Informe semanal ${r.week} listo` });
  return r;
}
