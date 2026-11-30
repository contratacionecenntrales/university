import { getEngines } from "./platform/engines";

if (process.env.SKIP_BOOT !== "1") {
  getEngines().bootAll().catch((e) => console.error("[plataforma] arranque de espacios fallido", e));
}
