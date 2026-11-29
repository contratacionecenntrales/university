import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { JsonFileAdapter, MemoryAdapter } from "@/db/adapters";
import { migrate, Store } from "@/db/store";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

const tmp = () => mkdtempSync(path.join(tmpdir(), "office-"));

describe("JsonFileAdapter", () => {
  it("guarda y recupera el estado completo entre reinicios", async () => {
    const file = path.join(tmp(), "office.json");
    const e1 = new Engine({ adapter: new JsonFileAdapter(file), connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    await e1.runTicks(30);
    const before = await e1.store.read((d) => ({ tick: d.counters.tick, leads: d.leads.length, brain: d.brain.length }));
    const e2 = new Engine({ adapter: new JsonFileAdapter(file), connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    const after = await e2.store.read((d) => ({ tick: d.counters.tick, leads: d.leads.length, brain: d.brain.length }));
    expect(after).toEqual(before);
  });

  it("aparta un fichero corrupto y arranca limpio en vez de caerse", async () => {
    const dir = tmp();
    const file = path.join(dir, "office.json");
    writeFileSync(file, "{ esto no es json");
    const s = new Store(new JsonFileAdapter(file));
    expect(await s.read((d) => d.counters.tick)).toBe(0);
    expect(readdirSync(dir).some((f) => f.startsWith("office.json.corrupt-"))).toBe(true);
  });

  it("reset borra lo persistido", async () => {
    const file = path.join(tmp(), "office.json");
    const e = new Engine({ adapter: new JsonFileAdapter(file), connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    await e.runTicks(10);
    await e.reset();
    const e2 = new Engine({ adapter: new JsonFileAdapter(file), connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    expect(await e2.store.read((d) => d.counters.tick)).toBe(0);
  });
});

describe("migración de datos antiguos", () => {
  it("completa campos y agentes que faltan sin perder lo guardado", () => {
    const old = {
      agents: [{ id: "sequencer", pausedBy: "human", pausedReason: "vacaciones", metrics: { tasksTotal: 99 } }],
      leads: [{ id: "l1", company: "Vieja", stage: "qualified" }],
      counters: { tick: 500, day: "2025-01-01", sentToday: 3, costTodayUsd: 0, tokensToday: 0, costTotalUsd: 1 },
      policy: { autopilot: true, thresholds: { bounceRatePct: 7 } },
    } as never;
    const d = migrate(old);
    expect(d.agents).toHaveLength(17);
    const seq = d.agents.find((a) => a.id === "sequencer")!;
    expect(seq.pausedReason).toBe("vacaciones");
    expect(seq.metrics.tasksTotal).toBe(99);
    expect(seq.metrics.recent).toEqual([]);
    expect(d.policy.thresholds.bounceRatePct).toBe(7);
    expect(d.policy.thresholds.spamRatePct).toBe(0.5);
    expect(d.policy.timing.followupAfterHours).toBe(72);
    expect(d.counters.tick).toBe(500);
    expect(d.counters.cooldowns).toEqual({});
    expect(d.counters.archived).toEqual({});
    expect(d.sources.length).toBeGreaterThan(0);
    expect(d.leads[0]!.lastTouchAt).toBeNull();
    expect(d.leads[0]!.metadata).toEqual({});
    expect(migrate(d)).toEqual(d); // idempotente
  });
});

describe("Store (concurrencia)", () => {
  it("una sola carga aunque lleguen varias lecturas a la vez", async () => {
    let loads = 0;
    const adapter = new MemoryAdapter();
    const orig = adapter.load.bind(adapter);
    adapter.load = async () => { loads++; await new Promise((r) => setTimeout(r, 20)); return orig(); };
    const s = new Store(adapter);
    await Promise.all([s.read((d) => d), s.read((d) => d), s.mutate((d) => d.counters.tick++), s.read((d) => d)]);
    expect(loads).toBe(1);
  });

  it("las mutaciones se serializan en orden aunque sean asíncronas", async () => {
    const s = new Store(new MemoryAdapter());
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((i) => s.mutate(async (d) => {
      await new Promise((r) => setTimeout(r, 10 * (5 - i))); // la primera es la más lenta
      order.push(i);
      d.counters.tick = i;
    })));
    expect(order).toEqual([1, 2, 3, 4]);
    expect(await s.read((d) => d.counters.tick)).toBe(4);
  });

  it("un error en una mutación no bloquea las siguientes", async () => {
    const s = new Store(new MemoryAdapter());
    await expect(s.mutate(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    await s.mutate((d) => { d.counters.tick = 7; });
    expect(await s.read((d) => d.counters.tick)).toBe(7);
  });

  it("la lectura no espera a una mutación lenta (la interfaz no se congela)", async () => {
    const s = new Store(new MemoryAdapter());
    await s.read((d) => d);
    let release!: () => void;
    const slow = s.mutate(() => new Promise<void>((r) => { release = r; }));
    const t0 = Date.now();
    await s.read((d) => d.counters.tick);
    expect(Date.now() - t0).toBeLessThan(50);
    release();
    await slow;
  });
});
