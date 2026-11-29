import { Engine } from "@/orchestrator/engine";
import { MemoryAdapter } from "@/db/adapters";
import { buildConnectors } from "@/connectors";
import { createRng } from "@/lib/sim";
import { checkInvariants } from "../tests/invariants";
// Uso: npm run soak  (5 semillas × 2000 ticks; informa de invariantes rotas)

const seeds = [1, 2, 3, 4, 5];
for (const seed of seeds) {
  const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(seed), mode: "simulation" });
  // política "humano ausente": todo lo de riesgo <= medio se resuelve solo
  await e.setPolicy({ autoResolveMaxRisk: "medium", autoRotateWinners: false });
  const found = new Map<string, number>();
  for (let t = 0; t < 2000; t++) {
    await e.tick();
    if (t % 100 === 99) {
      const d = await e.store.read((x) => x);
      for (const err of checkInvariants(d as never)) {
        const k = err.replace(/\d+/g, "#").replace(/:.*$/, "");
        if (!found.has(k)) found.set(k, t);
      }
    }
  }
  const s = await e.snapshot();
  const d = await e.store.read((x) => x);
  const kinds = new Map<string, number>();
  for (const x of d.decisions) kinds.set(x.title.replace(/[«"].*$/, "").replace(/\d+/g, "#").slice(0, 40), (kinds.get(x.title.replace(/[«"].*$/, "").replace(/\d+/g, "#").slice(0, 40)) ?? 0) + 1);
  console.log(`\n== seed ${seed}: leads ${s.metrics.leadsTotal} meet ${s.metrics.meetings} won ${s.metrics.byStage.won} replied ${s.metrics.byStage.replied} sentToday ${d.counters.sentToday} cost ${d.counters.costTodayUsd.toFixed(2)} paused ${d.agents.filter(a=>a.pausedBy).map(a=>a.id+':'+a.pausedReason).join(',')}`);
  console.log("decisiones:", [...kinds.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([k,v])=>`${v}× ${k}`).join(" | "));
  console.log("invariantes rotas:", [...found.entries()].map(([k, t]) => `${k} (desde ~${t})`).join("\n  ") || "ninguna");
}
