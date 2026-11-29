// Pruebas de resistencia: miles de ticks con distintas semillas y políticas; las invariantes
// deben cumplirse en todo momento y el sistema debe seguir produciendo resultados.
import { describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import type { OfficeData, PolicyPatch } from "@/domain/types";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

import { checkInvariants } from "./invariants";

const SCENARIOS: { name: string; policy: PolicyPatch; setup?: (d: OfficeData) => void }[] = [
  { name: "humano ausente (autonomía hasta riesgo medio)", policy: { autoResolveMaxRisk: "medium" } },
  { name: "sin autonomía (todo a humano, nadie decide)", policy: { autoResolveMaxRisk: "none" } },
  { name: "rotación automática de ganadoras", policy: { autoRotateWinners: true, autoResolveMaxRisk: "low" } },
  { name: "presupuesto mínimo", policy: { dailyBudgetUsd: 0.5, autoResolveMaxRisk: "medium" } },
  { name: "solo fuentes malas", policy: { autoResolveMaxRisk: "medium" },
    setup: (d) => { d.sources = [{ id: "lista-comprada-2019", name: "Lista comprada", active: true, quality: 0.2, leads: 0, sent: 0, bounces: 0, openedTick: 0 }]; } },
  { name: "cuota baja y pocos leads en memoria", policy: { dailySendCap: 20, maxActiveLeads: 300, simTicksPerDay: 60 } },
];

describe.each(SCENARIOS)("resistencia: $name", ({ policy, setup }) => {
  it.each([101, 202, 303])("semilla %i · 1200 ticks sin romper invariantes", async (seed) => {
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(seed), mode: "simulation" });
    await e.setPolicy(policy);
    if (setup) await e.store.mutate(setup);
    for (let block = 0; block < 12; block++) {
      await e.runTicks(100);
      const errs = await e.store.read((d) => checkInvariants(d as OfficeData, { stuckTicks: 150 }));
      expect(errs, `tick ${(block + 1) * 100}`).toEqual([]);
    }
    const d = await e.store.read((x) => x);
    expect(d.events.filter((x) => x.type === "error")).toEqual([]);
    // Ningún lead puede quedarse en "replied" más de un día simulado completo + margen, haya pausas o no
    const limit = d.policy.simTicksPerDay + 120;
    for (const l of d.leads.filter((x) => x.stage === "replied")) {
      const moved = d.events.findLast((ev) => ev.type === "lead_moved" && ev.payload?.leadId === l.id)?.tick ?? d.counters.tick;
      const waitingDecision = d.decisions.some((x) => x.status === "pending" && x.id === l.metadata.objectionDecision);
      if (!waitingDecision) expect(d.counters.tick - moved, `${l.company} lleva demasiado en replied`).toBeLessThan(limit);
    }
    expect(d.leads.length + Object.values(d.counters.archived).reduce((a, b) => a + (b ?? 0), 0)).toBeGreaterThan(50);
  }, 120_000);
});
