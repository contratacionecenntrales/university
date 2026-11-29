// Un test por cada fallo encontrado en la revisión: si alguno vuelve, este archivo lo detecta.
import { describe, expect, it } from "vitest";

import { findScript } from "@/brain/shared-brain";
import { buildConnectors } from "@/connectors";
import type { Connectors } from "@/connectors/types";
import { MemoryAdapter } from "@/db/adapters";
import type { Decision, Lead, OfficeData } from "@/domain/types";
import { createRng } from "@/lib/sim";
import { dayKey, waited, type TickCtx } from "@/orchestrator/context";
import { Engine } from "@/orchestrator/engine";

const engine = (seed = 11, connectors: Connectors = buildConnectors()) =>
  new Engine({ adapter: new MemoryAdapter(), connectors, rng: createRng(seed), mode: "simulation" });
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);

function lead(over: Partial<Lead> = {}): Lead {
  const now = new Date().toISOString();
  return {
    id: `lead_${Math.random().toString(36).slice(2)}`, company: "Clínica Test", contact: "Ana", email: `info${Math.random().toString(36).slice(2, 7)}@test.es`,
    phone: null, sector: "clínica dental", city: "Madrid", employees: 10, channel: "email", stage: "replied", score: 80, source: "google-places",
    variantId: null, touches: 1, lastTouchTick: 1, lastTouchAt: now, lockedBy: null, lockUntilTick: null, history: [{ at: now, agentId: "x", action: "test" }],
    metadata: {}, createdAt: now, updatedAt: now, ...over,
  };
}

/** Conectores simulados con el calendario y la voz controlables. */
function connectorsWith(over: Partial<Connectors>): Connectors {
  return { ...buildConnectors(), ...over };
}

describe("leads atascados", () => {
  it("varios leads con la misma objeción nueva se enlazan a UNA decisión y todos avanzan al resolverla", async () => {
    const e = engine();
    await e.store.mutate((d) => {
      for (let i = 0; i < 3; i++) d.leads.push(lead({ metadata: { objection: "Nos preocupa la privacidad" } }));
      for (const a of d.agents) if (a.id !== "objection_handler") a.pausedBy = "human";
    });
    await e.runTicks(2); // capacidad 2/tick: el tercer lead se atiende en el segundo tick
    const d = await read(e);
    const decisions = d.decisions.filter((x) => x.kind === "objection" && x.status === "pending");
    expect(decisions).toHaveLength(1);
    expect(d.leads.every((l) => l.metadata.objectionDecision === decisions[0]!.id)).toBe(true);
    await e.resolve(decisions[0]!.id, "save");
    await e.runTicks(2);
    const after = await read(e);
    expect(after.leads.every((l) => l.metadata.objection === undefined && l.metadata.objectionDecision === undefined)).toBe(true);
  });

  it("si la agenda no encuentra hueco, reintenta y tras 3 fallos lo cierra (no se queda en 'replied')", async () => {
    const calendar = { status: () => ({ id: "calendar", label: "Calendario", mode: "mock" as const, detail: "" }), book: async () => ({ booked: false, slot: null, tokens: 0, costUsd: 0 }) };
    const e = engine(1, connectorsWith({ calendar }));
    await e.store.mutate((d) => {
      d.leads.push(lead({ metadata: { readyToBook: true } }));
      for (const a of d.agents) if (a.id !== "scheduler") a.pausedBy = "human";
    });
    await e.runTicks(5);
    const l = (await read(e)).leads[0]!;
    expect(l.stage).toBe("lost");
    expect(l.metadata.bookFails).toBe(3);
  });

  it("un lead con teléfono que no contesta 3 veces se agenda por email (no se queda en 'replied')", async () => {
    const voice = { status: () => ({ id: "voice", label: "Voz", mode: "mock" as const, detail: "" }),
      call: async () => ({ outcome: "no_answer" as const, durationSec: 0, tokens: 0, costUsd: 0 }) };
    const e = engine(2, connectorsWith({ voice }));
    await e.store.mutate((d) => {
      d.leads.push(lead({ phone: "+34 600 000 000", metadata: { positive: true, replied: true } }));
      for (const a of d.agents) if (!["caller", "scheduler"].includes(a.id)) a.pausedBy = "human";
    });
    await e.runTicks(15);
    const l = (await read(e)).leads[0]!;
    expect(l.metadata.callAttempts).toBe(3);
    expect(["meeting", "lost"]).toContain(l.stage);
  });

  it("las llamadas se espacian (no 3 intentos en 3 ticks seguidos)", async () => {
    const voice = { status: () => ({ id: "voice", label: "Voz", mode: "mock" as const, detail: "" }),
      call: async () => ({ outcome: "no_answer" as const, durationSec: 0, tokens: 0, costUsd: 0 }) };
    const e = engine(2, connectorsWith({ voice }));
    await e.store.mutate((d) => {
      d.leads.push(lead({ phone: "+34 600 000 001", metadata: { positive: true } }));
      for (const a of d.agents) if (a.id !== "caller") a.pausedBy = "human";
    });
    await e.runTicks(3);
    expect((await read(e)).leads[0]!.metadata.callAttempts).toBe(1);
  });
});

describe("bucles de decisiones", () => {
  it("reanudar el email reinicia la salud del canal: no se vuelve a pausar en el tick siguiente", async () => {
    const e = engine(3);
    await e.store.mutate((d) => {
      d.sources = [{ id: "mala", name: "Mala", active: true, quality: 0.02, leads: 0, sent: 0, bounces: 0, openedTick: 0 }];
    });
    await e.runTicks(150);
    let d = await read(e);
    const dec = d.decisions.find((x) => x.status === "pending" && x.title.startsWith("Email pausado"))!;
    expect(dec).toBeDefined();
    await e.store.mutate((x) => { x.sources.push({ id: "buena", name: "Buena", active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: 0 }); x.sources[0]!.active = false; });
    await e.resolve(dec.id, "resume");
    await e.runTicks(5);
    d = await read(e);
    expect(d.agents.find((a) => a.id === "sequencer")!.pausedBy).toBeNull();
    expect(d.decisions.filter((x) => x.title.startsWith("Email pausado")).length).toBe(1);
  });

  it("'Ampliar muestra' no vuelve a preguntar en el tick siguiente", async () => {
    const e = engine(4);
    await e.runTicks(2);
    await e.store.mutate((d) => {
      const exp = d.experiments[0]!;
      exp.variants[0]!.sent = 100; exp.variants[0]!.replies = 25;
      exp.variants[1]!.sent = 100; exp.variants[1]!.replies = 5;
      for (const a of d.agents) if (a.id !== "ab_tester") a.pausedBy = "human";
    });
    await e.tick();
    const pick = (await read(e)).decisions.find((x) => x.kind === "pick" && x.status === "pending")!;
    expect(pick.options.some((o) => o.id === "extend")).toBe(true);
    await e.resolve(pick.id, "extend");
    await e.runTicks(5);
    expect((await read(e)).decisions.filter((x) => x.kind === "pick" && x.status === "pending")).toHaveLength(0);
  });

  it("la alerta de presupuesto sale una vez por día y nivel, aunque se resuelva", async () => {
    const e = engine(5);
    await e.setPolicy({ dailyBudgetUsd: 1000, autoResolveMaxRisk: "none" });
    await e.store.mutate((d) => { d.counters.costTodayUsd = 850; });
    await e.runTicks(6);
    let d = await read(e);
    const first = d.decisions.filter((x) => x.title.startsWith("Gasto diario"));
    expect(first).toHaveLength(1);
    await e.resolve(first[0]!.id, "ok");
    await e.runTicks(20);
    d = await read(e);
    expect(d.decisions.filter((x) => x.title.startsWith("Gasto diario"))).toHaveLength(1);
  });

  it("la alerta de caída de respuesta respeta su enfriamiento", async () => {
    const e = engine(6);
    await e.store.mutate((d) => {
      const ev = (tick: number, type: "email_sent" | "reply") => ({ id: `e${tick}${type}${Math.random()}`, tick, timestamp: new Date().toISOString(), agentId: "sequencer", type, message: "" });
      // 2 envíos por tick (muestra >= 40 por ventana); respuestas solo en la primera mitad -> caída del 100%
      for (let t = 1; t <= 60; t++) { d.events.push(ev(t, "email_sent"), ev(t, "email_sent")); if (t < 30 && t % 2 === 0) d.events.push(ev(t, "reply")); }
      d.counters.tick = 59;
      for (const a of d.agents) if (a.id !== "director") a.pausedBy = "human";
    });
    await e.setPolicy({ autoResolveMaxRisk: "none" });
    await e.runTicks(1); // tick 60 -> director
    const d1 = await read(e);
    const dec = d1.decisions.find((x) => x.title.startsWith("Caída de respuesta"));
    expect(dec).toBeDefined();
    await e.resolve(dec!.id, "wait");
    await e.runTicks(10);
    expect((await read(e)).decisions.filter((x) => x.title.startsWith("Caída de respuesta"))).toHaveLength(1);
  });
});

describe("tiempo y días", () => {
  it("en simulación, el día lógico avanza cada simTicksPerDay y reinicia la cuota", async () => {
    const e = engine(7);
    await e.setPolicy({ simTicksPerDay: 50, dailySendCap: 10 });
    await e.runTicks(49);
    expect((await read(e)).counters.sentToday).toBeLessThanOrEqual(10);
    await e.runTicks(2);
    const d = await read(e);
    expect(d.counters.day).toBe("sim-1");
    expect(d.counters.sentToday).toBeLessThan(10);
    expect(d.events.some((x) => x.message.startsWith("Nuevo día (sim-1)"))).toBe(true);
  });

  it("en modo real los plazos se miden en horas, no en ticks", () => {
    const ctx = { mode: "live", tick: 10_000, now: new Date("2026-01-10T12:00:00Z").toISOString() } as unknown as TickCtx;
    expect(waited(ctx, { tick: 9_999, at: "2026-01-10T11:00:00Z" }, 8, 72)).toBe(false); // 1 h < 72 h aunque pasen ticks
    expect(waited(ctx, { tick: 9_999, at: "2026-01-07T11:00:00Z" }, 8, 72)).toBe(true); // 73 h
    const sim = { ...ctx, mode: "simulation" } as TickCtx;
    expect(waited(sim, { tick: 9_995, at: null }, 8, 72)).toBe(false);
    expect(waited(sim, { tick: 9_990, at: null }, 8, 72)).toBe(true);
    expect(dayKey({ policy: { simTicksPerDay: 240 } } as OfficeData, 480, "simulation", ctx.now)).toBe("sim-2");
    expect(dayKey({ policy: { simTicksPerDay: 240 } } as OfficeData, 1, "live", "2026-01-10T23:30:00Z")).toBe("2026-01-11"); // Madrid
  });
});

describe("A/B y datos", () => {
  it("un seguimiento conserva la variante original del lead", async () => {
    const e = engine(8);
    await e.runTicks(40);
    const d = await read(e);
    const followed = d.events.filter((x) => x.type === "email_sent" && x.payload?.followup);
    expect(followed.length).toBeGreaterThan(0);
    for (const f of followed) {
      const first = d.events.find((x) => x.type === "email_sent" && !x.payload?.followup && x.payload?.leadId === f.payload?.leadId);
      if (first) expect(f.payload?.variantId).toBe(first.payload?.variantId);
    }
  });

  it("findScript no confunde 'contactéis' con el script de CTA", async () => {
    const d = await read(engine());
    expect(findScript(d, "objection_handler", "No me contactéis más")).toBeNull();
    expect(findScript(d, "objection_handler", "Ahora no tengo tiempo")?.id).toBe("b-obj-time");
  });

  it("el archivado mantiene contadores, totales y la lista de supresión", async () => {
    const e = engine(9);
    await e.setPolicy({ maxActiveLeads: 200 });
    await e.runTicks(400);
    const d = await read(e);
    const s = await e.snapshot();
    // Solo se archivan leads CERRADOS (los vivos siguen en el embudo): no deben acumularse en memoria
    const closedInMemory = d.leads.filter((l) => ["won", "lost", "disqualified", "unsubscribed"].includes(l.stage)).length;
    expect(closedInMemory).toBeLessThan(80);
    const archived = Object.values(d.counters.archived).reduce((a, b) => a + (b ?? 0), 0);
    expect(archived).toBeGreaterThan(0);
    expect(s.metrics.leadsTotal).toBe(d.leads.length + archived);
    expect(s.vault.archived).toBe(archived);
    expect(d.suppression.length).toBeGreaterThan(0);
  });

  it("los ids de eventos son únicos (también los de cambio de estado)", async () => {
    const e = engine(10);
    await e.runTicks(200);
    const d = await read(e);
    expect(new Set(d.events.map((x) => x.id)).size).toBe(d.events.length);
  });

  it("aprobar un descuento notifica 'won' al CRM", async () => {
    const pushed: string[] = [];
    const crm = { status: () => ({ id: "crm", label: "CRM", mode: "mock" as const, detail: "" }), push: async (ev: string, l: Lead) => { pushed.push(`${ev}:${l.company}`); } };
    const e = engine(12, connectorsWith({ crm }));
    let decision!: Decision;
    await e.store.mutate((d) => {
      const l = lead({ stage: "meeting", company: "Grande S.L." });
      d.leads.push(l);
      decision = { id: "offer1", agentId: "closer", kind: "approve", title: "Descuento", context: "", risk: "high", status: "pending", createdTick: 0,
        createdAt: new Date().toISOString(), resolution: null,
        options: [{ id: "yes", label: "Sí", description: "", action: { type: "approve_lead_offer", leadId: l.id, approved: true } }] };
      d.decisions.push(decision);
    });
    await e.resolve("offer1", "yes");
    expect(pushed).toEqual(["won:Grande S.L."]);
  });
});
