// Contabilidad del modelo de dinero: cada cliente ganado deja un acuerdo (Deal), un cliente vivo
// (ClientRecord) y actualiza caja, MRR, beneficio bruto y estadísticas por fuente y sector.
// Todo esto sobrevive al archivado de leads.
import { lifetimeGrossProfit, OFFERS } from "@/domain/offers";
import type { ClientRecord, Lead, OfferTest, OfferVariant, OfficeData, SegmentStats } from "@/domain/types";
import { uid } from "@/lib/sim";
import { ensureReferralCode } from "./referral";

export function segment(d: OfficeData, kind: "bySource" | "bySector", key: string): SegmentStats {
  const map = d.counters[kind];
  map[key] ??= { contacted: 0, replied: 0, meeting: 0, won: 0, revenue: 0 };
  return map[key]!;
}

/** Día lógico como número (simulación: cada simTicksPerDay ticks). */
export function dayNumber(d: Pick<OfficeData, "policy" | "counters">): number {
  return Math.floor(d.counters.tick / Math.max(1, d.policy.simTicksPerDay));
}

// ------------------------------------------------------------------ test A/B de oferta

export function ensureOfferTest(d: OfficeData): OfferTest | null {
  if (!d.policy.growth.offerTesting) return null;
  if (!d.counters.offerTest) {
    const c = OFFERS.core;
    d.counters.offerTest = {
      id: uid("otest"), status: "running", winnerId: null,
      variants: [
        { id: "garantia", label: `Garantía 30 días · ${c.setup} €`, setup: c.setup, guarantee: true, offered: 0, won: 0, revenue: 0 },
        { id: "precio", label: `Sin garantía · ${Math.round(c.setup * 0.84)} €`, setup: Math.round(c.setup * 0.84), guarantee: false, offered: 0, won: 0, revenue: 0 },
      ],
    };
  }
  return d.counters.offerTest;
}

/** Variante de oferta para el siguiente cierre: la ganadora si está decidido; si no, la menos presentada. */
export function pickOfferVariant(d: OfficeData): OfferVariant | null {
  const t = ensureOfferTest(d);
  if (!t) return null;
  if (t.status === "decided") return t.variants.find((v) => v.id === t.winnerId) ?? t.variants[0]!;
  return t.variants.reduce((a, b) => (a.offered <= b.offered ? a : b));
}

/** Ingreso por oferta presentada (la métrica correcta para comparar precios). */
export const revenuePerOffer = (v: OfferVariant) => (v.offered ? v.revenue / v.offered : 0);

// ------------------------------------------------------------------ cierre

export interface CloseOptions {
  discountPct?: number;
  variant?: OfferVariant | null;
  /** Paga 10 meses por 12 por adelantado. */
  annual?: boolean;
}

export function closeDeal(d: OfficeData, lead: Lead, now: string, opts: CloseOptions = {}): void {
  if (lead.deal) return; // idempotente
  ensureReferralCode(lead);
  const isDownsell = !!lead.metadata.downsell;
  const offer = isDownsell ? OFFERS.downsell : OFFERS.core;
  const baseSetup = !isDownsell && opts.variant ? opts.variant.setup : offer.setup;
  const factor = 1 - (opts.discountPct ?? 0) / 100;
  lead.deal = {
    offerId: offer.id, offerName: offer.name + (!isDownsell && opts.variant ? ` (${opts.variant.label})` : ""),
    setup: Math.round(baseSetup * factor), monthly: offer.monthly,
    setupCost: offer.setupCost, monthlyCost: offer.monthlyCost, upsells: [], wonTick: d.counters.tick, wonAt: now,
  };
  const deposit = Number(lead.metadata.depositPaid ?? 0);
  const annual = !!opts.annual && offer.monthly > 0;
  // Caja de entrada: alta (el depósito ya cobrado se descuenta del alta) + primera cuota, o 10 meses si paga el año
  const firstPayment = (annual ? offer.monthly * 10 : offer.monthly) + lead.deal.setup - deposit;
  const m = d.counters.money;
  m.clients += 1;
  m.cash += firstPayment;
  m.mrr += lead.deal.monthly;
  m.mrrCost += lead.deal.monthlyCost;
  m.setupGross += lead.deal.setup - lead.deal.setupCost;
  m.ltgp += lifetimeGrossProfit(lead.deal, d.policy.economics.expectedLifetimeMonths) - (annual ? offer.monthly * 2 : 0);
  if (isDownsell) m.downsells += 1;
  if (annual) m.annualPrepaid += 1;
  if (!lead.metadata.f_won) {
    lead.metadata.f_won = true;
    d.counters.funnel.won = (d.counters.funnel.won ?? 0) + 1;
    segment(d, "bySource", lead.source).won += 1;
    segment(d, "bySector", lead.sector).won += 1;
  }
  const revenue = lead.deal.setup + (annual ? offer.monthly * 10 : offer.monthly);
  segment(d, "bySource", lead.source).revenue += revenue;
  segment(d, "bySector", lead.sector).revenue += revenue;
  if (!isDownsell && opts.variant) {
    opts.variant.won += 1;
    opts.variant.revenue += lead.deal.setup;
  }
  const client: ClientRecord = {
    id: uid("cli"), leadId: lead.id, company: lead.company, sector: lead.sector, source: lead.source, offerId: offer.id,
    monthly: offer.monthly, monthlyCost: offer.monthlyCost, wonTick: d.counters.tick, health: 85, status: "active", churnTick: null,
    prepaidUntilDay: annual ? dayNumber(d) + 360 : null, testimonial: false,
    guarantee: !isDownsell && !!opts.variant?.guarantee, daysActive: 0, fitScore: lead.score,
  };
  d.clients.push(client);
}

export function addUpsell(d: OfficeData, lead: Lead): boolean {
  if (!lead.deal || lead.deal.upsells.includes(OFFERS.upsell.id)) return false;
  const u = OFFERS.upsell;
  lead.deal.upsells.push(u.id);
  lead.deal.setup += u.setup;
  lead.deal.setupCost += u.setupCost;
  const m = d.counters.money;
  m.upsells += 1;
  m.cash += u.setup;
  m.setupGross += u.setup - u.setupCost;
  m.ltgp += u.setup - u.setupCost;
  segment(d, "bySource", lead.source).revenue += u.setup;
  segment(d, "bySector", lead.sector).revenue += u.setup;
  return true;
}

/** Baja de un cliente: sale del MRR. Con garantía y en el primer mes, se le devuelve la primera cuota. */
export function churnClient(d: OfficeData, c: ClientRecord, guaranteeRefund: boolean): void {
  if (c.status === "churned") return;
  c.status = "churned";
  c.churnTick = d.counters.tick;
  const m = d.counters.money;
  m.mrr -= c.monthly;
  m.mrrCost -= c.monthlyCost;
  m.churned += 1;
  if (guaranteeRefund) m.cash -= c.monthly;
}
