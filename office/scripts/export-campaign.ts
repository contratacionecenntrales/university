// Exporta la campaña de Asturias para la plantilla de n8n (municipios y búsquedas por sector).
// Uso: npx tsx --tsconfig tsconfig.json scripts/export-campaign.ts
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ASTURIAS_OFICINAS_VIRTUALES as c } from "../src/campaigns/asturias";

const out = {
  campaign: c.id,
  municipalities: c.municipalities,
  sectors: Object.fromEntries(c.sectors.map((s) => [s.key, { label: s.label, queries: s.queries }])),
};
writeFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "n8n", "plantillas", "asturias-campana.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`✓ ${Object.keys(out.sectors).length} sectores · ${out.municipalities.length} municipios`);
