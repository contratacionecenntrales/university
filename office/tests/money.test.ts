// Modelo de dinero y palancas de crecimiento: cada camino se fuerza con un azar "guionizado".
import { describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import { createInitialData } from "@/db/store";
import { lifetimeGrossProfit, OFFERS } from "@/domain/offers";
import type { Lead, OfficeData } from "@/domain/types";
import { askJarvis, LocalJarvis } from "@/jarvis/jarvis";
import { createRng, type Rng } from "@/lib/sim";
import { economics, findBottleneck, funnelRates, unitEconomics } from "@/orchestrator/economics";
import { Engine } from "@/orchestrator/engine";
import { addUpsell, closeDeal } from "@/orchestrator/money";

/** Azar guionizado: devuelve los valores en orden (y luego `rest`). */
function scripted(values: number[], rest = 0.99): Rng {
  let i = 0;
  const next = () => (i < values.length ? values[i++]! : rest);
  return { next, int: (a, b) => Math.floor(next() * (b - a + 1)) + a, pick: (arr) => arr[Math.floor(next() * arr.length) % arr.length]!, chance: (p) => next() < p };
}

const engine = (rng: Rng = createRng(1)) => new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng, mode: "simulation" });
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);
const only = (e: Engine, ...ids: string[]) => e.store.mutate((d) => { for (const a of d.agents) a.pausedBy = ids.includes(a.id) ? null : "human"; });

function lead(over: Partial<Lead> = {}): Lead {
  const now = new Date().toISOString();
  return {
    id: `lead_${Math.random().toString(36).slice(2)}`, company: "Clínica Test", contact: "Ana", email: `info${Math.random().toString(36).slice(2, 7)}@test.es`,
    phone: null, sector: "clínica dental", city: "Madrid", employees: 20, channel: "email", stage: "meeting", score: 70, source: "google-places",
    variantId: null, touches: 1, lastTouchTick: 0, lastTouchAt: now, lockedBy: null, lockUntilTick: null, history: [], metadata: {}, createdAt: now, updatedAt: now, ...over,
  };
}

describe("contabilidad del modelo de dinero", () => {
  it("cerrar un acuerdo suma caja, MRR, margen y LTGP; es idempotente", () => {
    const d = createInitialData();
    const l = lead();
    closeDeal(d, l, "2026-01-01T00:00:00Z");
    closeDeal(d, l, "2026-01-01T00:00:00Z");
    const c = OFFERS.core, m = d.counters.money;
    expect(m.clients).toBe(1);
    expect(m.cash).toBe(c.setup + c.monthly);
    expect(m.mrr).toBe(c.monthly);
    expect(m.mrrCost).toBe(c.monthlyCost);
    expect(m.setupGross).toBe(c.setup - c.setupCost);
    expect(m.ltgp).toBe(lifetimeGrossProfit(c, d.policy.economics.expectedLifetimeMonths));
    expect(d.counters.funnel.won).toBe(1);
    expect(l.deal?.offerId).toBe(c.id);
  });

  it("downsell y descuento aprobado usan la oferta y el precio correctos; el upsell se suma una vez", () => {
    const d = createInitialData();
    const a = lead({ metadata: { downsell: true } });
    closeDeal(d, a, "x");
    expect(a.deal?.offerId).toBe(OFFERS.downsell.id);
    expect(d.counters.money.downsells).toBe(1);
    const b = lead();
    closeDeal(d, b, "x", { discountPct: 10 });
    expect(b.deal?.setup).toBe(Math.round(OFFERS.core.setup * 0.9));
    expect(addUpsell(d, b)).toBe(true);
    expect(addUpsell(d, b)).toBe(false);
    expect(b.deal?.setup).toBe(Math.round(OFFERS.core.setup * 0.9) + OFFERS.upsell.setup);
    expect(d.counters.money.upsells).toBe(1);
  });

  it("economía unitaria: CAC, LTGP:CAC y recuperación con cifras exactas", () => {
    const d = createInitialData();
    d.counters.tick = d.policy.simTicksPerDay * 10; // 10 días simulados
    d.counters.costTotalUsd = 100;
    for (let i = 0; i < 4; i++) closeDeal(d, lead(), "x");
    const u = unitEconomics(d);
    const spend = 100 * d.policy.economics.usdToEur + d.policy.economics.fixedCostPerDayEur * 10;
    expect(u.totalSpendEur).toBeCloseTo(spend, 1);
    expect(u.cacEur).toBeCloseTo(spend / 4, 1);
    const ltgp = lifetimeGrossProfit(OFFERS.core, d.policy.economics.expectedLifetimeMonths);
    expect(u.ltgpPerClientEur).toBeCloseTo(ltgp, 1);
    expect(u.ltgpToCac).toBeCloseTo(ltgp / (spend / 4), 0);
    const setupGross = OFFERS.core.setup - OFFERS.core.setupCost;
    expect(u.paybackMonths).toBeCloseTo(Math.max(0, spend / 4 - setupGross) / (OFFERS.core.monthly - OFFERS.core.monthlyCost), 1);
  });
});

describe("cuello de botella", () => {
  const withFunnel = (f: Partial<Record<string, number>>, noShows = 0, contactedPerDay?: number) => {
    const d = createInitialData();
    d.counters.tick = d.policy.simTicksPerDay * 2;
    Object.assign(d.counters.funnel, f);
    d.counters.money.noShows = noShows;
    if (contactedPerDay) d.counters.funnel.contacted = contactedPerDay * 2;
    return d;
  };
  it("sin datos suficientes no da conclusiones", () => {
    expect(findBottleneck(withFunnel({ contacted: 10 })).constraint).toBe("datos");
  });
  it("detecta poca respuesta", () => {
    expect(findBottleneck(withFunnel({ contacted: 600, replied: 12, meeting: 6, showed: 5, won: 2 })).constraint).toBe("respuesta");
  });
  it("detecta mala asistencia (con ausencias)", () => {
    const d = withFunnel({ contacted: 600, replied: 60, meeting: 30, showed: 10, won: 4 }, 20);
    expect(funnelRates(d).show).toBeCloseTo(10 / 30, 5);
    expect(findBottleneck(d).constraint).toBe("asistencia");
  });
  it("detecta cierre bajo", () => {
    expect(findBottleneck(withFunnel({ contacted: 600, replied: 60, meeting: 30, showed: 25, won: 2 })).constraint).toBe("cierre");
  });
  it("si todo convierte por encima de la referencia, el límite es el volumen", () => {
    const b = findBottleneck(withFunnel({ contacted: 600, replied: 60, meeting: 30, showed: 25, won: 10 }));
    expect(b.constraint).toBe("volumen");
    expect(b.advice.length).toBeGreaterThan(0);
  });
  it("poco uso de la cuota diaria = falta volumen", () => {
    expect(findBottleneck(withFunnel({ replied: 3, meeting: 2, showed: 2, won: 1 }, 0, 40)).constraint).toBe("volumen");
  });
});

describe("palancas en los agentes", () => {
  it("speed to lead: el agente de voz llama primero a quien acaba de responder", async () => {
    const e = engine();
    await only(e, "caller");
    await e.store.mutate((d) => {
      for (let i = 0; i < 3; i++) d.leads.push(lead({ id: `cold${i}`, stage: "qualified", channel: "phone", phone: `+34 600 00${i}`, score: 95 }));
      d.leads.push(lead({ id: "hot", stage: "replied", phone: "+34 611 111 111", score: 60, metadata: { positive: true, repliedTick: 0 } }));
    });
    await e.tick();
    const d = await read(e);
    expect(d.leads.find((l) => l.id === "hot")!.metadata.callAttempts).toBe(1);
    expect(d.counters.money.speedCount).toBe(1);
  });

  it("recordatorio antes de la reunión", async () => {
    const e = engine();
    await only(e, "scheduler");
    await e.store.mutate((d) => { d.leads.push(lead({ id: "m1", metadata: { meetingTick: 0 } })); });
    await e.runTicks(5);
    const d = await read(e);
    expect(d.leads[0]!.metadata.reminded).toBe(true);
    expect(d.counters.money.reminders).toBe(1);
  });

  it("no-show: se reagenda una vez; a la segunda se da por perdido (blando)", async () => {
    // closer: chance(show)=no (0.99) en ambas reuniones
    const e = engine(scripted([], 0.99));
    await only(e, "closer");
    await e.store.mutate((d) => { d.leads.push(lead({ id: "ns", metadata: { meetingTick: 0 } })); });
    await e.runTicks(9);
    let l = (await read(e)).leads[0]!;
    expect(l.stage).toBe("replied");
    expect(l.metadata).toMatchObject({ rebooked: true, readyToBook: true });
    await e.store.mutate((d) => { const x = d.leads[0]!; x.stage = "meeting"; x.metadata.meetingTick = d.counters.tick; delete x.metadata.readyToBook; });
    await e.runTicks(9);
    const d = await read(e);
    l = d.leads[0]!;
    expect(l.stage).toBe("lost");
    expect(l.metadata.softLost).toBe(true);
    expect(d.counters.money.noShows).toBe(2);
  });

  it("cierre ganado: acuerdo, upsell y referido", async () => {
    // show (0.1<0.6) · gana (0.1) · upsell (0.1<0.3) · referido (0.1<0.35) · datos del referido
    const e = engine(scripted([0.1, 0.1, 0.1, 0.1], 0.2));
    await only(e, "closer");
    await e.store.mutate((d) => { d.leads.push(lead({ id: "w", metadata: { meetingTick: 0 } })); });
    await e.runTicks(9);
    const d = await read(e);
    const w = d.leads.find((l) => l.id === "w")!;
    expect(w.stage).toBe("won");
    expect(w.deal?.upsells).toEqual([OFFERS.upsell.id]);
    expect(d.counters.money).toMatchObject({ clients: 1, upsells: 1, referrals: 1 });
    expect(d.counters.funnel).toMatchObject({ showed: 1, won: 1 });
    const ref = d.leads.find((l) => l.source === "referidos")!;
    expect(ref.metadata.referredBy).toBe("w");
    expect(ref.sector).toBe(w.sector);
    expect(d.sources.some((s) => s.id === "referidos")).toBe(true);
  });

  it("objeción de precio no superada -> downsell (en vez de perderlo)", async () => {
    // script falla (0.9 >= 0.55) · downsell sí (0.1 < 0.5)
    const e = engine(scripted([0.9, 0.1]));
    await only(e, "objection_handler");
    await e.store.mutate((d) => { d.leads.push(lead({ id: "o", stage: "replied", metadata: { objection: "Es caro" } })); });
    await e.tick();
    const l = (await read(e)).leads[0]!;
    expect(l.stage).toBe("replied");
    expect(l.metadata).toMatchObject({ downsell: true, readyToBook: true });
  });

  it("reactivación: solo pérdidas blandas, una vez, nunca a suprimidos ni a quien dijo que no", async () => {
    const e = engine();
    await only(e, "sequencer");
    await e.store.mutate((d) => {
      d.leads.push(lead({ id: "soft", stage: "lost", email: "soft@x.es", metadata: { softLost: true, lostTick: 0, bookAttempted: true, positive: true, f_contacted: true } }));
      d.leads.push(lead({ id: "no", stage: "lost", email: "no@x.es", metadata: { lostTick: 0 } })); // dijo que no
      d.leads.push(lead({ id: "sup", stage: "lost", email: "sup@x.es", metadata: { softLost: true, lostTick: 0 } }));
      d.suppression.push("sup@x.es");
      d.counters.tick = 200;
    });
    await e.runTicks(5);
    const d = await read(e);
    const soft = d.leads.find((l) => l.id === "soft")!;
    expect(soft.stage).toBe("contacted");
    expect(soft.metadata).toMatchObject({ reactivated: true, downsell: true, softLost: true, f_contacted: true });
    expect(soft.metadata.bookAttempted).toBeUndefined(); // marcas de la vida anterior limpiadas
    expect(d.leads.find((l) => l.id === "no")!.stage).toBe("lost");
    expect(d.leads.find((l) => l.id === "sup")!.stage).toBe("lost");
    expect(d.events.filter((x) => x.payload?.reactivation).map((x) => x.payload?.leadId)).toEqual(["soft"]);
    expect(d.counters.money.reactivated).toBe(1);
    expect(d.counters.funnel.contacted ?? 0).toBe(0); // no se vuelve a contar en el embudo
  });

  it("los contadores de dinero sobreviven al archivado", async () => {
    const e = engine(createRng(4));
    await e.setPolicy({ maxActiveLeads: 150 });
    await e.runTicks(600);
    const d = await read(e);
    const wonInMemory = d.leads.filter((l) => l.stage === "won").length;
    expect(d.counters.money.clients).toBeGreaterThanOrEqual(wonInMemory);
    expect(economics(d).unit.clients).toBe(d.counters.money.clients);
    expect(d.counters.money.clients).toBeGreaterThan(0);
  });
});

describe("Jarvis habla de negocio", () => {
  it("responde con las cuentas y con el cuello de botella", async () => {
    const e = engine(createRng(2));
    await e.runTicks(500);
    const j = new LocalJarvis();
    const money = await askJarvis(e, "¿Cuánto facturamos?", j);
    const d = await read(e);
    expect(money.reply).toContain(`${d.counters.money.clients} clientes`);
    expect(money.reply).toMatch(/ratio .* a 1/);
    const bn = await askJarvis(e, "¿Cuál es mi cuello de botella?", j);
    expect(bn.reply).toMatch(/cuello de botella/i);
  });
});
