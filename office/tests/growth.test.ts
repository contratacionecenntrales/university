// Mejoras 13-20: lead magnet, depósito, test de oferta, pago anual, testimonios, salud/bajas,
// segmentos, informe semanal y webhooks de cobro/baja.
import { describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import { createInitialData } from "@/db/store";
import { OFFERS } from "@/domain/offers";
import type { Lead, OfficeData } from "@/domain/types";
import { askJarvis, LocalJarvis } from "@/jarvis/jarvis";
import { createRng, type Rng } from "@/lib/sim";
import type { TickCtx } from "@/orchestrator/context";
import { resolveDecision } from "@/orchestrator/decisions";
import { clientsSummary, economics, segmentRows } from "@/orchestrator/economics";
import { Engine } from "@/orchestrator/engine";
import { onNewDay, weeklyReport } from "@/orchestrator/growth";
import { churnClient, closeDeal, ensureOfferTest, pickOfferVariant } from "@/orchestrator/money";
import { runRetention } from "@/orchestrator/retention";

import { checkInvariants } from "./invariants";

function scripted(values: number[], rest = 0.99): Rng {
  let i = 0;
  const next = () => (i < values.length ? values[i++]! : rest);
  return { next, int: (a, b) => Math.floor(next() * (b - a + 1)) + a, pick: (arr) => arr[Math.floor(next() * arr.length) % arr.length]!, chance: (p) => next() < p };
}
const engine = (rng: Rng = createRng(1)) => new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng, mode: "simulation" });
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);
const only = (e: Engine, ...ids: string[]) => e.store.mutate((d) => { for (const a of d.agents) a.pausedBy = ids.includes(a.id) ? null : "human"; });
const ctxFor = (d: OfficeData, rng: Rng = scripted([], 0.5), mode: "simulation" | "live" = "simulation"): TickCtx =>
  ({ d, tick: d.counters.tick, now: "2026-11-30T10:00:00Z", rng, connectors: buildConnectors(), mode, work: new Map() });

function lead(over: Partial<Lead> = {}): Lead {
  const now = new Date().toISOString();
  return {
    id: `lead_${Math.random().toString(36).slice(2)}`, company: "Clínica Test", contact: "Ana", email: `info${Math.random().toString(36).slice(2, 7)}@test.es`,
    phone: null, sector: "clínica dental", city: "Madrid", employees: 20, channel: "email", stage: "meeting", score: 80, source: "google-places",
    variantId: null, touches: 1, lastTouchTick: 0, lastTouchAt: now, lockedBy: null, lockUntilTick: null, history: [], metadata: {}, createdAt: now, updatedAt: now, ...over,
  };
}

describe("lead magnet (entrantes)", () => {
  it("genera leads entrantes en simulación y el archivista los manda directos a agendar", async () => {
    const e = engine();
    await only(e, "prospector", "researcher", "enricher", "verifier", "archivist");
    await e.setPolicy({ growth: { inboundPerDay: 240 } }); // 1 por tick
    await e.runTicks(12);
    const d = await read(e);
    const inbound = d.leads.filter((l) => l.source === "lead-magnet");
    expect(inbound.length).toBeGreaterThan(0);
    expect(d.counters.money.inbound).toBe(inbound.length);
    expect(inbound.some((l) => l.stage === "replied" && l.metadata.readyToBook)).toBe(true);
    expect(inbound.every((l) => l.stage !== "contacted")).toBe(true); // nunca se les hace prospección en frío
  });

  it("desactivado no genera nada", async () => {
    const e = engine();
    await only(e, "prospector");
    await e.setPolicy({ growth: { leadMagnet: false } });
    await e.runTicks(30);
    expect((await read(e)).leads.some((l) => l.source === "lead-magnet")).toBe(false);
  });

  it("regresión: el prospector nunca prospecta las fuentes «referidos» ni «lead-magnet»", async () => {
    const e = engine();
    await only(e, "prospector");
    await e.store.mutate((d) => {
      for (const s of d.sources) s.active = false;
      d.sources.push({ id: "referidos", name: "Referidos", active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: 0 });
    });
    await e.setPolicy({ growth: { leadMagnet: false } });
    await e.runTicks(20);
    expect((await read(e)).leads.filter((l) => l.source === "referidos")).toHaveLength(0);
  });

  it("los leads entrantes por webhook llegan marcados", async () => {
    const e = engine();
    await e.ingestLeads([{ company: "Dental Sol", email: "hola@dentalsol.es", inbound: true }], "web");
    const d = await read(e);
    expect(d.leads[0]!.metadata.inbound).toBe(true);
    expect(d.counters.money.inbound).toBe(1);
  });
});

describe("depósito para reservar", () => {
  it("cobra la señal al agendar y la descuenta del alta", async () => {
    const e = engine(scripted([], 0.1));
    await only(e, "scheduler");
    await e.setPolicy({ growth: { depositEur: 50 } });
    await e.store.mutate((d) => { d.leads.push(lead({ id: "r", stage: "replied", metadata: { positive: true, readyToBook: true } })); });
    await e.runTicks(4);
    const d = await read(e);
    const l = d.leads[0]!;
    expect(l.stage).toBe("meeting");
    expect(l.metadata.depositPaid).toBe(50);
    expect(d.counters.money).toMatchObject({ deposits: 50, cash: 50 });
    // Al cerrar, el alta descuenta la señal: caja total = alta + cuota
    const dd = structuredClone(d);
    closeDeal(dd, dd.leads[0]!, "x");
    expect(dd.counters.money.cash).toBe(OFFERS.core.setup + OFFERS.core.monthly);
  });

  it("quien no quiere dejar la señal se pierde en blando (reactivable)", async () => {
    const e = engine(scripted([], 0.99));
    await only(e, "scheduler");
    await e.setPolicy({ growth: { depositEur: 50 } });
    await e.store.mutate((d) => { d.leads.push(lead({ id: "r", stage: "replied", metadata: { positive: true, readyToBook: true } })); });
    await e.runTicks(4);
    const l = (await read(e)).leads[0]!;
    expect(l.stage).toBe("lost");
    expect(l.metadata.softLost).toBe(true);
  });
});

describe("test de oferta", () => {
  it("mide ingreso por oferta y propone la ganadora con muestra suficiente", async () => {
    const e = engine();
    await only(e, "closer");
    await e.store.mutate((d) => {
      const t = ensureOfferTest(d)!;
      t.variants[0]!.offered = 40; t.variants[0]!.won = 12; t.variants[0]!.revenue = 12 * 1900;
      t.variants[1]!.offered = 40; t.variants[1]!.won = 14; t.variants[1]!.revenue = 14 * 1596;
    });
    await e.tick();
    const d = await read(e);
    const dec = d.decisions.find((x) => x.title.startsWith("Elegir oferta"))!;
    expect(dec).toBeTruthy();
    // garantía: 570 €/oferta vs precio: 558,6 €/oferta -> gana garantía aunque cierre menos
    expect(dec.options.find((o) => o.recommended)!.id).toBe("garantia");
    await e.store.mutate((x) => { resolveDecision(x, dec.id, "garantia", "human", "ok", "x"); });
    const after = await read(e);
    expect(after.counters.offerTest).toMatchObject({ status: "decided", winnerId: "garantia" });
    expect(pickOfferVariant(after)!.id).toBe("garantia");
  });

  it("antes de decidir presenta la variante menos usada; la garantía se guarda en el cliente", () => {
    const d = createInitialData();
    const t = ensureOfferTest(d)!;
    t.variants[0]!.offered = 3;
    expect(pickOfferVariant(d)!.id).toBe("precio");
    const l = lead();
    closeDeal(d, l, "x", { variant: t.variants[0]! });
    expect(l.deal!.setup).toBe(OFFERS.core.setup);
    expect(d.clients[0]!.guarantee).toBe(true);
    expect(t.variants[0]!.won).toBe(1);
    expect(t.variants[0]!.revenue).toBe(OFFERS.core.setup);
  });

  it("desactivado: sin test", () => {
    const d = createInitialData();
    d.policy.growth.offerTesting = false;
    expect(pickOfferVariant(d)).toBeNull();
  });
});

describe("pago anual", () => {
  it("cobra 10 cuotas por adelantado y no cobra la cuota diaria durante el año", () => {
    const d = createInitialData();
    closeDeal(d, lead(), "x", { annual: true });
    const m = d.counters.money;
    expect(m.cash).toBe(OFFERS.core.setup + OFFERS.core.monthly * 10);
    expect(m.annualPrepaid).toBe(1);
    expect(d.clients[0]!.prepaidUntilDay).toBe(360);
    const before = m.cash;
    onNewDay(ctxFor(d, scripted([], 0.99)));
    expect(m.cash).toBe(before);
    expect(m.recurringCash).toBe(0);
  });

  it("un cliente mensual cobra su cuota prorrateada a diario", () => {
    const d = createInitialData();
    closeDeal(d, lead(), "x");
    const before = d.counters.money.cash;
    onNewDay(ctxFor(d, scripted([], 0.99)));
    expect(d.counters.money.cash).toBeCloseTo(before + OFFERS.core.monthly / 30, 5);
  });
});

describe("salud, riesgo y bajas", () => {
  it("con salud baja crea una decisión de riesgo; la llamada de éxito la recupera", () => {
    const d = createInitialData();
    closeDeal(d, lead({ company: "Dental Riesgo" }), "x");
    d.clients[0]!.health = 35;
    const ctx = ctxFor(d, scripted([], 0.99));
    onNewDay(ctx);
    runRetention(ctx); // el riesgo de baja (con motivos) lo evalúa la retención cada día
    const dec = d.decisions.find((x) => x.title.includes("Dental Riesgo"))!;
    expect(dec.risk).toBe("low");
    expect(clientsSummary(d).atRiskList[0]!.company).toBe("Dental Riesgo");
    resolveDecision(d, dec.id, "save", "human", "ok", "x");
    expect(d.clients[0]!.health).toBe(80);
    expect(d.counters.money.saved).toBe(1);
  });

  it("salud a cero = baja; con garantía en el primer mes se devuelve la cuota", () => {
    const d = createInitialData();
    const t = ensureOfferTest(d)!;
    closeDeal(d, lead(), "x", { variant: t.variants[0]! });
    const c = d.clients[0]!;
    c.health = 1;
    const cash = d.counters.money.cash;
    onNewDay(ctxFor(d, scripted([], 0.99))); // desgaste int(0,2) con 0.99 -> 2
    expect(c.status).toBe("churned");
    const m = d.counters.money;
    expect(m.churned).toBe(1);
    expect(m.mrr).toBe(0);
    expect(m.cash).toBeCloseTo(cash + OFFERS.core.monthly / 30 - OFFERS.core.monthly, 5);
  });

  it("los clientes de peor encaje se desgastan más rápido", () => {
    const d = createInitialData();
    closeDeal(d, lead({ score: 90 }), "x");
    closeDeal(d, lead({ score: 55 }), "x");
    for (let i = 0; i < 5; i++) onNewDay(ctxFor(d, scripted([], 0.6)));
    const [good, bad] = d.clients;
    expect(bad!.health).toBeLessThan(good!.health);
  });

  it("baja sin garantía no devuelve nada; la baja es idempotente", () => {
    const d = createInitialData();
    closeDeal(d, lead(), "x");
    const cash = d.counters.money.cash;
    churnClient(d, d.clients[0]!, false);
    churnClient(d, d.clients[0]!, true);
    expect(d.counters.money).toMatchObject({ churned: 1, mrr: 0, cash });
  });

  it("testimonios: clientes sanos con recorrido -> prueba social en el Shared Brain", () => {
    const d = createInitialData();
    closeDeal(d, lead({ company: "Dental Feliz" }), "x");
    d.clients[0]!.daysActive = 6;
    onNewDay(ctxFor(d, scripted([0.1, 0.1, 0.1]))); // poco desgaste, sin baja dura, sí testimonio
    expect(d.clients[0]!.testimonial).toBe(true);
    expect(d.counters.money.testimonials).toBe(1);
    expect(d.brain.some((b) => b.title === "Caso de éxito: Dental Feliz")).toBe(true);
  });

  it("modo real: no simula cobros ni desgaste (llegan por webhook)", () => {
    const d = createInitialData();
    closeDeal(d, lead(), "x");
    const cash = d.counters.money.cash;
    onNewDay(ctxFor(d, scripted([], 0.99), "live"));
    expect(d.counters.money.cash).toBe(cash);
    expect(d.clients[0]!.health).toBe(85);
  });
});

describe("webhooks de cobro y baja", () => {
  it("payment suma caja recurrente y churn da de baja al cliente", async () => {
    const e = engine();
    await e.store.mutate((d) => { const l = lead({ id: "c1", stage: "won" }); d.leads.push(l); closeDeal(d, l, "x"); });
    const cash = (await read(e)).counters.money.cash;
    await e.externalEvent({ type: "payment", leadId: "c1", amount: 290 });
    let d = await read(e);
    expect(d.counters.money.cash).toBe(cash + 290);
    expect(d.counters.money.recurringCash).toBe(290);
    await e.externalEvent({ type: "churn", leadId: "c1" });
    d = await read(e);
    expect(d.clients[0]!.status).toBe("churned");
    await expect(e.externalEvent({ type: "payment", leadId: "c1" })).rejects.toThrow(/Cliente activo/);
  });
});

describe("segmentos e informe semanal", () => {
  it("regresión: una llamada cuenta como contacto aunque el lead salte de cualificado a respondido", async () => {
    const e = engine();
    await e.store.mutate((d) => { d.leads.push(lead({ id: "tel", stage: "qualified", channel: "phone", phone: "+34 600 123 123", source: "directorio-colegios" })); });
    await e.externalEvent({ type: "call", leadId: "tel", outcome: "interested" });
    const d = await read(e);
    expect(d.leads[0]!.stage).toBe("replied");
    expect(d.counters.bySource["directorio-colegios"]).toMatchObject({ contacted: 1, replied: 1 });
    expect(checkInvariants(d)).toEqual([]);
  });

  it("segmentos ordenados por ingreso con ingreso por contacto", () => {
    const rows = segmentRows({ a: { contacted: 100, replied: 10, meeting: 4, won: 1, revenue: 2000 }, b: { contacted: 10, replied: 5, meeting: 3, won: 2, revenue: 4000 } });
    expect(rows.map((r) => r.key)).toEqual(["b", "a"]);
    expect(rows[0]!.revenuePerContact).toBe(400);
    expect(rows[1]!.replyRate).toBeCloseTo(0.1);
  });

  it("los cierres alimentan fuente y sector; el informe semanal resume y avisa a Jarvis", () => {
    const d = createInitialData();
    closeDeal(d, lead({ source: "lead-magnet", sector: "veterinaria" }), "x");
    expect(d.counters.bySource["lead-magnet"]).toMatchObject({ won: 1, revenue: OFFERS.core.setup + OFFERS.core.monthly });
    expect(d.counters.bySector["veterinaria"]!.won).toBe(1);
    for (let i = 0; i < 7; i++) onNewDay(ctxFor(d, scripted([], 0.99)));
    expect(d.reports).toHaveLength(1);
    const r = d.reports[0]!;
    expect(r.week).toBe(1);
    expect(r.newClients).toBe(1);
    expect(r.text).toMatch(/1 cliente nuevo/);
    expect(r.topSource).toBe("lead-magnet");
    expect(d.jarvis.messages.at(-1)!.text).toMatch(/^📊 Informe de la semana 1/);
    expect(d.counters.weekStart).toMatchObject({ week: 1, days: 0, clients: 1 });
    const r2 = weeklyReport(ctxFor(d));
    expect(r2.newClients).toBe(0);
    expect(economics(d).reports).toHaveLength(2);
  });
});

describe("Jarvis entiende las nuevas preguntas", () => {
  const ask = async (q: string, setup: (d: OfficeData) => void) => {
    const e = engine();
    await e.store.mutate(setup);
    return (await askJarvis(e, q, new LocalJarvis())).reply;
  };
  it("qué fuente rinde más", async () => {
    const t = await ask("¿Qué fuente rinde más?", (d) => {
      d.counters.bySource = { "google-places": { contacted: 200, replied: 10, meeting: 4, won: 1, revenue: 2200 }, "lead-magnet": { contacted: 20, replied: 20, meeting: 10, won: 3, revenue: 6600 } };
    });
    expect(t).toMatch(/lead-magnet/);
  });
  it("clientes en riesgo", async () => {
    const t = await ask("¿Hay clientes en riesgo?", (d) => { closeDeal(d, lead({ company: "Dental Peligro" }), "x"); d.clients[0]!.health = 20; });
    expect(t).toMatch(/Dental Peligro/);
  });
  it("informe semanal", async () => {
    const t = await ask("Dame el informe semanal", (d) => { weeklyReport(ctxFor(d)); });
    expect(t).toMatch(/Informe de la semana 1/);
  });
});

describe("invariantes con las nuevas palancas", () => {
  it("cada ganado tiene su ficha de cliente tras una simulación larga", async () => {
    const e = engine(createRng(7));
    await e.setPolicy({ autopilot: true, growth: { depositEur: 50 } });
    await e.runTicks(900);
    const d = await read(e);
    expect(checkInvariants(d)).toEqual([]);
    for (const l of d.leads.filter((x) => x.stage === "won")) expect(d.clients.some((c) => c.leadId === l.id)).toBe(true);
    expect(d.clients.length).toBe(d.counters.money.clients);
  }, 60_000);
});
