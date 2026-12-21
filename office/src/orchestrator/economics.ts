// Economía unitaria y cuello de botella (marcos de Hormozi):
// - LTGP:CAC >= 3:1 -> el negocio puede escalar; < 1 -> cada cliente cuesta más de lo que deja.
// - Se arregla UNA cosa: la etapa del embudo más alejada de su referencia.
import { engineStats } from "./attribution";
import type { FunnelStep, OfferTest, OfficeData, SegmentStats, WeeklyReport } from "@/domain/types";

/** Referencias orientativas de un embudo B2B sano (ajustables). */
export const BENCHMARKS = { reply: 0.08, book: 0.4, show: 0.7, close: 0.3 } as const;
export type Constraint = "volumen" | "respuesta" | "agendado" | "asistencia" | "cierre" | "datos";

export interface UnitEconomics {
  clients: number;
  cashEur: number;
  mrrEur: number;
  ltgpPerClientEur: number;
  /** Coste de adquisición por cliente: IA + conectores (USD→EUR) + costes fijos prorrateados. */
  cacEur: number;
  ltgpToCac: number;
  /** Meses para recuperar el CAC con el margen mensual. */
  paybackMonths: number;
  /** Caja de los primeros 30 días por cliente frente al CAC (>1 = el cliente se paga solo). */
  cash30ToCac: number;
  totalSpendEur: number;
}

export interface FunnelRates {
  counts: Record<FunnelStep, number>;
  reply: number;
  book: number;
  show: number;
  close: number;
}

export interface Bottleneck {
  constraint: Constraint;
  title: string;
  metric: string;
  advice: string[];
}

export interface SegmentRow extends SegmentStats {
  key: string;
  replyRate: number;
  winRate: number;
  /** Ingreso por cada lead contactado: dónde rinde más cada contacto. */
  revenuePerContact: number;
}

export interface ClientsSummary {
  active: number;
  churned: number;
  atRisk: number;
  avgHealth: number | null;
  churnRatePct: number;
  annual: number;
  testimonials: number;
  /** Clientes activos con salud < 40, de peor a mejor (máx. 10). */
  atRiskList: { id: string; company: string; health: number }[];
}

export interface Economics {
  unit: UnitEconomics;
  segments: { bySource: SegmentRow[]; bySector: SegmentRow[] };
  clients: ClientsSummary;
  offerTest: OfferTest | null;
  reports: WeeklyReport[];
  funnel: FunnelRates;
  bottleneck: Bottleneck;
  speedToLead: number | null;
  showRatePct: number | null;
  money: OfficeData["counters"]["money"];
  /** Motores de captación en los últimos 30 días (coste por interesado). */
  engines: ReturnType<typeof engineStats>;
}

const days = (d: Readonly<OfficeData>) => Math.max(1, Math.ceil(d.counters.tick / Math.max(1, d.policy.simTicksPerDay)));

export function funnelRates(d: Readonly<OfficeData>): FunnelRates {
  const f = d.counters.funnel ?? {};
  const noShows = d.counters.money?.noShows ?? 0;
  const counts = { qualified: f.qualified ?? 0, contacted: f.contacted ?? 0, replied: f.replied ?? 0, meeting: f.meeting ?? 0, showed: f.showed ?? 0, won: f.won ?? 0 };
  const r = (a: number, b: number) => (b > 0 ? a / b : 0);
  // Asistencia = presentados / (presentados + ausencias): una reunión reagendada cuenta cada vez que se celebra o se falla
  return { counts, reply: r(counts.replied, counts.contacted), book: r(counts.meeting, counts.replied), show: r(counts.showed, counts.showed + noShows), close: r(counts.won, counts.showed) };
}

export function unitEconomics(d: Readonly<OfficeData>, mode: "simulation" | "live" = "simulation"): UnitEconomics {
  const m = d.counters.money;
  const e = d.policy.economics;
  // En modo real los costes fijos van por días reales; en simulación por días simulados
  const elapsedDays = mode === "simulation" ? days(d) : Math.max(1, Math.ceil(d.counters.tick / 1440));
  const totalSpendEur = d.counters.costTotalUsd * e.usdToEur + e.fixedCostPerDayEur * elapsedDays;
  const clients = m.clients;
  const cacEur = clients ? totalSpendEur / clients : totalSpendEur;
  const ltgpPerClientEur = clients ? m.ltgp / clients : 0;
  const monthlyMarginPerClient = clients ? (m.mrr - m.mrrCost) / clients : 0;
  const setupGrossPerClient = clients ? m.setupGross / clients : 0;
  const cash30PerClient = clients ? m.cash / clients : 0;
  const round = (x: number, k = 100) => Math.round(x * k) / k;
  return {
    clients, cashEur: round(m.cash), mrrEur: round(m.mrr), ltgpPerClientEur: round(ltgpPerClientEur), cacEur: round(cacEur),
    ltgpToCac: cacEur > 0 ? round(ltgpPerClientEur / cacEur, 10) : 0,
    // Meses de margen mensual necesarios para recuperar lo que no cubre el margen del alta
    paybackMonths: monthlyMarginPerClient > 0 ? round(Math.max(0, cacEur - setupGrossPerClient) / monthlyMarginPerClient, 10) : 0,
    cash30ToCac: cacEur > 0 ? round(cash30PerClient / cacEur, 10) : 0,
    totalSpendEur: round(totalSpendEur),
  };
}

const ADVICE: Record<Constraint, { title: string; advice: string[] }> = {
  volumen: { title: "Faltan conversaciones (volumen)", advice: [
    "Más volumen antes que más trucos: sube la cuota diaria o abre otra fuente de leads de calidad.",
    "Activa la reactivación de la base de datos: los leads «casi» son los más baratos.",
    "Pide referidos a cada cliente ganado: es el lead más barato y el que mejor cierra."] },
  respuesta: { title: "Poca respuesta al primer contacto", advice: [
    "El problema es la oferta o el gancho, no el canal: haz la oferta más irresistible (resultado soñado, rapidez, garantía).",
    "Lanza un test A/B de ángulo (llamadas perdidas en € vs. ahorro de horas) cambiando una sola variable.",
    "Ofrece la auditoría gratuita como entrada: pide poco y da valor primero."] },
  agendado: { title: "Responden pero no agendan", advice: [
    "Velocidad: contesta a los interesados en minutos, no en horas (speed to lead).",
    "Reduce la fricción: propón dos huecos concretos en vez de «¿cuándo te viene bien?».",
    "Llama a quien respondió por email: la voz agenda más que el texto."] },
  asistencia: { title: "Agendan pero no se presentan", advice: [
    "Recordatorios a las 24 h y 1 h con el valor de la reunión, no solo la hora.",
    "Confirma por WhatsApp y reagenda automáticamente a quien falla.",
    "Agenda lo más cerca posible: cuanto más lejos la cita, más ausencias."] },
  cierre: { title: "Se presentan pero no compran", advice: [
    "Revierte el riesgo: garantía clara de resultados o devolución.",
    "Ofrece downsell a quien no llega al precio, en vez de perderlo.",
    "Lleva casos reales del mismo sector a la reunión: la prueba social cierra."] },
  datos: { title: "Aún no hay datos suficientes", advice: [
    "Deja trabajar al equipo unos ciclos más: con menos de 30 contactos cualquier conclusión es ruido."] },
};

export function findBottleneck(d: Readonly<OfficeData>): Bottleneck {
  const f = funnelRates(d);
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  if (f.counts.contacted < 30) return { constraint: "datos", ...ADVICE.datos, metric: `${f.counts.contacted} contactados` };
  // Volumen: si casi no se usa la cuota diaria, el límite está en la entrada del embudo
  const perDay = f.counts.contacted / days(d);
  const candidates: { c: Constraint; score: number; metric: string }[] = [];
  if (perDay < d.policy.dailySendCap * 0.35) candidates.push({ c: "volumen", score: perDay / (d.policy.dailySendCap * 0.35), metric: `${Math.round(perDay)} contactos/día de ${d.policy.dailySendCap}` });
  candidates.push({ c: "respuesta", score: f.reply / BENCHMARKS.reply, metric: `respuesta ${pct(f.reply)} (ref. ${pct(BENCHMARKS.reply)})` });
  if (f.counts.replied >= 10) candidates.push({ c: "agendado", score: f.book / BENCHMARKS.book, metric: `agendado ${pct(f.book)} (ref. ${pct(BENCHMARKS.book)})` });
  if (f.counts.meeting >= 8) candidates.push({ c: "asistencia", score: f.show / BENCHMARKS.show, metric: `asistencia ${pct(f.show)} (ref. ${pct(BENCHMARKS.show)})` });
  if (f.counts.showed >= 8) candidates.push({ c: "cierre", score: f.close / BENCHMARKS.close, metric: `cierre ${pct(f.close)} (ref. ${pct(BENCHMARKS.close)})` });
  const worst = candidates.sort((a, b) => a.score - b.score)[0]!;
  // Si todas las etapas están por encima de su referencia, el límite es la cantidad que entra al embudo
  if (worst.score >= 1 && worst.c !== "volumen") {
    return { constraint: "volumen", title: "El embudo convierte bien: falta volumen", metric: `todas las etapas sobre referencia; ${Math.round(perDay)} contactos/día`,
      advice: ADVICE.volumen.advice };
  }
  return { constraint: worst.c, ...ADVICE[worst.c], metric: worst.metric };
}

export function segmentRows(map: Record<string, SegmentStats>): SegmentRow[] {
  return Object.entries(map).map(([key, s]) => ({
    key, ...s,
    replyRate: s.contacted ? s.replied / s.contacted : 0,
    winRate: s.contacted ? s.won / s.contacted : 0,
    revenuePerContact: s.contacted ? Math.round((s.revenue / s.contacted) * 100) / 100 : 0,
  })).sort((a, b) => b.revenue - a.revenue || b.contacted - a.contacted);
}

export function clientsSummary(d: Readonly<OfficeData>): ClientsSummary {
  const active = d.clients.filter((c) => c.status === "active");
  const churned = d.clients.length - active.length;
  return {
    active: active.length, churned, atRisk: active.filter((c) => c.health < 40).length,
    avgHealth: active.length ? Math.round(active.reduce((a, c) => a + c.health, 0) / active.length) : null,
    churnRatePct: d.clients.length ? Math.round((churned / d.clients.length) * 1000) / 10 : 0,
    annual: d.clients.filter((c) => c.prepaidUntilDay !== null).length,
    testimonials: d.clients.filter((c) => c.testimonial).length,
    atRiskList: active.filter((c) => c.health < 40).sort((a, b) => a.health - b.health).slice(0, 10).map((c) => ({ id: c.id, company: c.company, health: c.health })),
  };
}

export function economics(d: Readonly<OfficeData>, mode: "simulation" | "live" = "simulation"): Economics {
  const m = d.counters.money;
  const meetings = (d.counters.funnel?.showed ?? 0) + m.noShows;
  return {
    unit: unitEconomics(d, mode),
    segments: { bySource: segmentRows(d.counters.bySource), bySector: segmentRows(d.counters.bySector) },
    clients: clientsSummary(d),
    offerTest: d.counters.offerTest,
    reports: d.reports.slice(-6),
    funnel: funnelRates(d),
    bottleneck: findBottleneck(d),
    speedToLead: m.speedCount ? Math.round((m.speedSum / m.speedCount) * 10) / 10 : null,
    showRatePct: meetings ? Math.round(((d.counters.funnel?.showed ?? 0) / meetings) * 1000) / 10 : null, // = funnel.show
    money: m,
    engines: engineStats(d, latestTimestamp(d)),
  };
}

/** «Ahora» para la ventana de 30 días sin depender del reloj del sistema (sirve en simulación y en real). */
function latestTimestamp(d: Readonly<OfficeData>): string {
  return d.events.at(-1)?.timestamp ?? new Date().toISOString();
}
