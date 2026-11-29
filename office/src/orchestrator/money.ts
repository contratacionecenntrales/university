// Contabilidad del modelo de dinero: cada cliente ganado deja un acuerdo (Deal) y actualiza
// caja, MRR y beneficio bruto de por vida. Los contadores sobreviven al archivado de leads.
import { lifetimeGrossProfit, OFFERS } from "@/domain/offers";
import type { Lead, OfficeData } from "@/domain/types";

export function closeDeal(d: OfficeData, lead: Lead, now: string, opts: { discountPct?: number } = {}): void {
  if (lead.deal) return; // idempotente
  const offer = lead.metadata.downsell ? OFFERS.downsell : OFFERS.core;
  const factor = 1 - (opts.discountPct ?? 0) / 100;
  lead.deal = {
    offerId: offer.id, offerName: offer.name, setup: Math.round(offer.setup * factor), monthly: offer.monthly,
    setupCost: offer.setupCost, monthlyCost: offer.monthlyCost, upsells: [], wonTick: d.counters.tick, wonAt: now,
  };
  const m = d.counters.money;
  m.clients += 1;
  m.cash += lead.deal.setup + lead.deal.monthly; // alta + primera cuota: caja en los primeros 30 días
  m.mrr += lead.deal.monthly;
  m.mrrCost += lead.deal.monthlyCost;
  m.setupGross += lead.deal.setup - lead.deal.setupCost;
  m.ltgp += lifetimeGrossProfit(lead.deal, d.policy.economics.expectedLifetimeMonths);
  if (lead.metadata.downsell) m.downsells += 1;
  d.counters.funnel.won = (d.counters.funnel.won ?? 0) + (lead.metadata.f_won ? 0 : 1);
  lead.metadata.f_won = true;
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
  return true;
}
