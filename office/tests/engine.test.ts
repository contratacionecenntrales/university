import { describe, expect, it } from "vitest";

import { zTest } from "@/agents/behaviors";
import { contextFor, findScript } from "@/brain/shared-brain";
import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import { AGENT_IDS } from "@/domain/catalog";
import type { OfficeData, Variant } from "@/domain/types";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

function engine(seed = 7) {
  return new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(seed), mode: "simulation" });
}
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);

describe("catálogo", () => {
  it("tiene entre 12 y 17 agentes repartidos en las 4 zonas", async () => {
    const d = await read(engine());
    expect(d.agents.length).toBeGreaterThanOrEqual(12);
    expect(d.agents.length).toBeLessThanOrEqual(17);
    expect(new Set(d.agents.map((a) => a.zone))).toEqual(new Set(["command", "leadgen", "outreach", "calling"]));
    expect(new Set(AGENT_IDS).size).toBe(AGENT_IDS.length);
  });
});

describe("motor de simulación", () => {
  it("mueve leads por el embudo, envía, recibe respuestas y agenda reuniones", async () => {
    const e = engine();
    await e.runTicks(250);
    const s = await e.snapshot();
    expect(s.metrics.tick).toBe(250);
    expect(s.metrics.leadsTotal).toBeGreaterThan(100);
    expect(s.metrics.byStage.contacted + s.metrics.byStage.replied + s.metrics.byStage.meeting + s.metrics.byStage.won).toBeGreaterThan(20);
    expect(s.metrics.meetings).toBeGreaterThan(0);
    expect(s.experiments.length).toBeGreaterThan(0);
    const d = await read(e);
    expect(d.events.some((ev) => ev.type === "reply")).toBe(true);
    expect(d.events.filter((ev) => ev.type === "error")).toEqual([]);
    // trazabilidad: cada lead guarda su historial
    expect(d.leads.every((l) => l.history.length >= 1)).toBe(true);
  });

  it("respeta la cuota diaria de envíos", async () => {
    const e = engine();
    await e.setPolicy({ dailySendCap: 15 });
    await e.runTicks(120);
    const d = await read(e);
    expect(d.counters.sentToday).toBeLessThanOrEqual(15);
  });

  it("un agente pausado no trabaja", async () => {
    const e = engine();
    await e.setAgentPaused("prospector", true, "test");
    await e.runTicks(20);
    const d = await read(e);
    expect(d.leads.length).toBe(0);
    expect(d.agents.find((a) => a.id === "prospector")!.status).toBe("paused");
  });

  it("los locks impiden que dos agentes trabajen el mismo lead y caducan solos", async () => {
    const e = engine();
    await e.runTicks(3);
    await e.store.mutate((d) => { for (const l of d.leads) { l.lockedBy = "otro"; l.lockUntilTick = d.counters.tick + 2; } });
    const before = (await read(e)).leads.filter((l) => l.stage === "sourced").length;
    await e.tick();
    const mid = await read(e);
    expect(mid.leads.filter((l) => l.stage === "sourced" && l.lockedBy === "otro").length).toBe(before);
    await e.runTicks(4);
    const after = await read(e);
    expect(after.leads.filter((l) => l.lockedBy === "otro").length).toBe(0);
  });
});

describe("Entregabilidad + Autonomy Engine", () => {
  it("pausa el email y desactiva la fuente mala cuando se disparan los rebotes", async () => {
    const e = engine(3);
    await e.store.mutate((d) => {
      d.sources = d.sources.map((s) => ({ ...s, active: false }));
      d.sources.push({ id: "lista-comprada-2019", name: "Lista comprada 2019", active: true, quality: 0.05, leads: 0, sent: 0, bounces: 0, openedTick: 0 });
      // Sin Investigador: que no abra otras fuentes (algunas también malas) y el escenario sea determinista
      d.agents.find((a) => a.id === "researcher")!.pausedBy = "human";
      // Sin auditoría del Director: a veces desactiva la fuente antes (con 25 envíos) y el canal se frena solo; aquí se prueba Entregabilidad
      d.policy.directorEveryTicks = 100_000;
    });
    await e.runTicks(200);
    const d = await read(e);
    const seq = d.agents.find((a) => a.id === "sequencer")!;
    expect(seq.pausedBy).toBe("autonomy");
    expect(d.sources.find((s) => s.id === "lista-comprada-2019")!.active).toBe(false);
    const dec = d.decisions.find((x) => x.title.startsWith("Email pausado"));
    expect(dec?.status).toBe("pending"); // riesgo medio: espera a un humano con la política por defecto
    await e.resolve(dec!.id, "resume50");
    const after = await read(e);
    const s2 = after.agents.find((a) => a.id === "sequencer")!;
    expect(s2.pausedBy).toBeNull();
    expect(s2.capacity).toBe(2); // reanudado al 50%
  });

  it("auto-resuelve decisiones de bajo riesgo tras el periodo de gracia, nunca las críticas", async () => {
    const e = engine();
    await e.store.mutate((d) => {
      const base = { agentId: "director", kind: "decide" as const, context: "", status: "pending" as const, createdTick: 0,
        createdAt: new Date().toISOString(), resolution: null,
        options: [{ id: "a", label: "A", description: "", action: { type: "noop" as const }, recommended: true }] };
      d.decisions.push({ ...base, id: "low", title: "bajo", risk: "low" }, { ...base, id: "crit", title: "crítico", risk: "critical" },
        { ...base, id: "high", title: "alto", risk: "high" });
    });
    await e.runTicks(10);
    const d = await read(e);
    expect(d.decisions.find((x) => x.id === "low")!.resolution?.by).toBe("autonomy");
    expect(d.decisions.find((x) => x.id === "crit")!.status).toBe("pending");
    expect(d.decisions.find((x) => x.id === "high")!.status).toBe("pending");
    await e.setPolicy({ autoResolveMaxRisk: "high" });
    await e.runTicks(1);
    const d2 = await read(e);
    expect(d2.decisions.find((x) => x.id === "high")!.status).toBe("resolved");
    expect(d2.decisions.find((x) => x.id === "crit")!.status).toBe("pending");
  });

  it("pausa a los agentes que gastan al agotar el presupuesto diario", async () => {
    const e = engine();
    await e.setPolicy({ dailyBudgetUsd: 0.01 });
    await e.runTicks(40);
    const d = await read(e);
    expect(d.agents.filter((a) => a.pausedReason?.startsWith("Presupuesto")).length).toBeGreaterThan(0);
  });
});

describe("Shared Brain", () => {
  it("inyecta por prioridad y respeta el ámbito", async () => {
    const e = engine();
    await e.brainAdd({ category: "rule", title: "Solo Madrid", content: "Prioriza Madrid", priority: 5, scope: ["archivist"] });
    const d = await read(e);
    expect(contextFor(d, "archivist")).toContain("Prioriza Madrid");
    expect(contextFor(d, "copywriter")).not.toContain("Prioriza Madrid");
    expect(contextFor(d, "copywriter")).toContain("Cliente ideal");
  });

  it("encuentra scripts de objeciones por palabras clave", async () => {
    const d = await read(engine());
    expect(findScript(d, "objection_handler", "Es caro")?.id).toBe("b-obj-price");
    expect(findScript(d, "objection_handler", "Ya tenemos proveedor")?.id).toBe("b-obj-provider");
    expect(findScript(d, "objection_handler", "Nos preocupa la privacidad")).toBeNull();
  });

  it("las instrucciones por chat se guardan como regla del agente", async () => {
    const e = engine();
    const answer = await e.command("copywriter", "Usa asuntos de máximo 5 palabras", true);
    expect(answer.length).toBeGreaterThan(0);
    const d = await read(e);
    const rule = d.brain.find((b) => b.content === "Usa asuntos de máximo 5 palabras");
    expect(rule?.scope).toEqual(["copywriter"]);
    expect(d.events.some((ev) => ev.type === "instruction" && ev.agentId === "copywriter")).toBe(true);
  });
});

describe("A/B y decisiones", () => {
  it("test z detecta diferencias significativas", () => {
    const v = (sent: number, replies: number): Variant => ({ id: "x", label: "x", subject: "", angle: "", sent, replies, bounces: 0, simTrueReplyRate: 0 });
    expect(zTest(v(200, 30), v(200, 10))).toBeGreaterThan(1.64);
    expect(zTest(v(200, 12), v(200, 10))).toBeLessThan(1.64);
  });

  it("elegir variante cierra el experimento y escribe un aprendizaje", async () => {
    const e = engine();
    await e.runTicks(3);
    const exp = (await read(e)).experiments[0]!;
    await e.store.mutate((d) => {
      d.decisions.push({ id: "pick1", agentId: "ab_tester", kind: "pick", title: "Elegir", context: "", risk: "low", status: "pending",
        createdTick: d.counters.tick, createdAt: new Date().toISOString(), resolution: null,
        options: [{ id: "w", label: "W", description: "", action: { type: "select_variant", experimentId: exp.id, variantId: exp.variants[0]!.id } }] });
    });
    await e.resolve("pick1", "w");
    const d = await read(e);
    expect(d.experiments[0]!.status).toBe("decided");
    expect(d.brain.some((b) => b.category === "learning" && b.title.startsWith("Ganadora"))).toBe(true);
    await expect(e.resolve("pick1", "w")).rejects.toThrow(/ya está resuelta/);
  });
});

describe("webhooks reales", () => {
  it("ingiere leads sin duplicar y registra desenlaces externos", async () => {
    const e = engine();
    const r1 = await e.ingestLeads([{ company: "Clínica Sol", email: "info@clinicasol.es", sector: "clínica dental" }], "n8n");
    const r2 = await e.ingestLeads([{ company: "Clínica Sol", email: "INFO@clinicasol.es" }], "n8n");
    expect(r1.created).toBe(1);
    expect(r2.duplicates).toBe(1);
    await e.externalEvent({ type: "unsubscribe", email: "info@clinicasol.es" });
    const d = await read(e);
    expect(d.leads[0]!.stage).toBe("unsubscribed");
    expect(d.suppression).toContain("info@clinicasol.es");
  });
});

describe("persistencia", () => {
  it("el estado sobrevive a un reinicio del motor", async () => {
    const adapter = new MemoryAdapter();
    const e1 = new Engine({ adapter, connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    await e1.runTicks(15);
    const e2 = new Engine({ adapter, connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    const d = await read(e2);
    expect(d.counters.tick).toBe(15);
    expect(d.leads.length).toBeGreaterThan(0);
  });
});
