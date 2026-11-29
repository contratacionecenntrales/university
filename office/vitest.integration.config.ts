import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Pruebas contra el servidor Next.js de producción real (requiere `next build` previo).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { environment: "node", include: ["tests/integration/**/*.test.ts"], testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false },
});
