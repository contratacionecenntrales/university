// Reinicia la oficina a los datos semilla (¡borra leads, eventos y decisiones!).
import { Engine } from "@/orchestrator/engine";

await new Engine().reset();
console.log("Oficina reiniciada.");
process.exit(0);
