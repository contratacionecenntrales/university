import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Plantillas de n8n contra n8n real en Docker (requiere `next build` previo y Docker).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { environment: "node", include: ["tests/n8n/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 600_000, fileParallelism: false },
});
