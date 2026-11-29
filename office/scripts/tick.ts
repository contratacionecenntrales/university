// Ejecuta N ticks contra el almacenamiento configurado (útil para cron en servidores sin proceso persistente).
// Uso: npm run tick -- 10
import { Engine } from "@/orchestrator/engine";

const n = Number(process.argv[2] ?? 1);
const engine = new Engine();
await engine.runTicks(Number.isFinite(n) && n > 0 ? n : 1);
const s = await engine.snapshot();
console.log(`tick ${s.metrics.tick} · leads ${s.metrics.leadsTotal} · reuniones ${s.metrics.meetings} · decisiones pendientes ${s.metrics.pendingDecisions}`);
process.exit(0);
