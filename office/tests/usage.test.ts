// Uso mensual por espacio y límite mensual de IA del plan.
import { describe, expect, it } from "vitest";

import { buildWorkspaceConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";
import { usage } from "@/orchestrator/usage";
import type { OfficeData } from "@/domain/types";

const mk = (clock = () => new Date("2026-12-10T10:00:00Z")) =>
  new Engine({ adapter: new MemoryAdapter(), connectors: buildWorkspaceConnectors("demo"), rng: createRng(3), mode: "simulation", clock });
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);

describe("uso mensual", () => {
  it("cuenta coste de IA, envíos, leads y reuniones del mes", async () => {
    const e = mk();
    await e.setPolicy({ autopilot: false });
    await e.runTicks(150);
    const d = await read(e);
    const u = d.counters.usage!;
    expect(u.month).toBe("2026-12");
    expect(u.costUsd).toBeGreaterThan(0);
    expect(u.costUsd).toBeCloseTo(d.counters.costTotalUsd, 6);
    expect(u.sends).toBeGreaterThan(0);
    expect(u.leads).toBeGreaterThan(0);
    expect(u.leads).toBeLessThanOrEqual(d.leads.length + Object.values(d.counters.archived).reduce((a, b) => a + b, 0));
  });

  it("al cambiar de mes, el anterior pasa al histórico", () => {
    const d = { counters: {} } as unknown as OfficeData;
    usage(d, "2026-11-30T23:00:00Z").sends = 7;
    const dec = usage(d, "2026-12-01T00:10:00Z");
    expect(dec).toMatchObject({ month: "2026-12", sends: 0 });
    expect(d.counters.usageHistory).toEqual([expect.objectContaining({ month: "2026-11", sends: 7 })]);
  });
});

describe("límite mensual de IA del plan", () => {
  it("avisa al 80 %, pausa los agentes de coste al 100 % y los reanuda al ampliar el plan", async () => {
    const e = mk();
    await e.runTicks(40);
    const spent = (await read(e)).counters.usage!.costUsd;
    // Límite justo por encima de lo gastado: el aviso del 80 % llega y luego el tope
    e.limits = { maxDailySends: null, monthlyCostUsd: spent / 0.85 };
    await e.runTicks(1);
    let d = await read(e);
    expect(d.counters.usage!.warned80).toBe(true);
    expect(d.jarvis.messages.at(-1)!.text).toMatch(/% de la IA incluida/);
    for (let i = 0; i < 200 && !(await read(e)).counters.usage!.capped; i++) await e.runTicks(1);
    d = await read(e);
    expect(d.counters.usage!.capped).toBe(true);
    const copy = d.agents.find((a) => a.id === "copywriter")!;
    expect(copy.pausedBy).toBe("autonomy");
    expect(copy.pausedReason).toMatch(/Límite mensual de IA del plan/);
    const costAtCap = d.counters.usage!.costUsd;
    await e.runTicks(20);
    expect((await read(e)).counters.usage!.costUsd).toBeLessThan(costAtCap * 1.15); // casi no crece
    // Plan ampliado: se reanudan
    e.limits = { maxDailySends: null, monthlyCostUsd: costAtCap * 10 };
    await e.runTicks(1);
    d = await read(e);
    expect(d.agents.find((a) => a.id === "copywriter")!.pausedBy).toBeNull();
    expect(d.counters.usage!.capped).toBe(false);
  });

  it("sin límite (clave propia o demostración) nunca pausa por coste mensual", async () => {
    const e = mk();
    await e.runTicks(120);
    expect((await read(e)).agents.some((a) => a.pausedReason?.includes("Límite mensual"))).toBe(false);
  });
});
