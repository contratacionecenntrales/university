// Estructura de las plantillas de n8n (sin Docker). La prueba completa con n8n real: npm run test:n8n
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const DIR = path.resolve(process.cwd(), "..", "n8n", "plantillas");
const files = readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "asturias-campana.json");
const load = (f: string) => JSON.parse(readFileSync(path.join(DIR, f), "utf8")) as {
  name: string; nodes: { name: string; type: string; parameters: Record<string, unknown> }[]; connections: Record<string, unknown>;
};

describe("plantillas de n8n", () => {
  it("hay una por canal y rutas de webhook únicas", () => {
    expect(files.sort()).toEqual(["calendar-calcom.json", "email-resend.json", "enrich-cascada.json", "enrich-hunter.json", "events-resend.json",
      "leads-apify.json", "leads-asturias.json", "leads-campana.json", "leads-google-places.json", "voice-vapi-result.json", "voice-vapi.json"]);
    const paths = files.map((f) => load(f).nodes.find((n) => n.type === "n8n-nodes-base.webhook")!.parameters.path);
    expect(new Set(paths).size).toBe(files.length);
  });

  it.each(files)("%s: Webhook → Procesar → Responder, con CONFIG, token, prueba de conexión y sin secretos reales", (f) => {
    const wf = load(f);
    const code = String(wf.nodes.find((n) => n.name === "Procesar")!.parameters.jsCode);
    expect(wf.connections).toMatchObject({ Webhook: { main: [[{ node: "Procesar" }]] }, Procesar: { main: [[{ node: "Responder" }]] } });
    expect(wf.nodes.find((n) => n.name === "Webhook")!.parameters).toMatchObject({ httpMethod: "POST", responseMode: "responseNode" });
    expect(code).toContain("const CONFIG = {");
    expect(code).toContain("x-connection-test");
    expect(code).toContain("Bearer ${CONFIG.TOKEN}");
    expect(code).not.toMatch(/sk_live|re_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}/); // solo marcadores
    // El JavaScript del nodo es válido (se envuelve en una función async, como hace n8n)
    expect(() => new Function(`return (async function(){ ${code} })`)).not.toThrow();
  });

  it("la plantilla de Asturias lleva los municipios y búsquedas de la campaña", async () => {
    const { ASTURIAS_OFICINAS_VIRTUALES: c } = await import("@/campaigns/asturias");
    const exported = JSON.parse(readFileSync(path.join(DIR, "asturias-campana.json"), "utf8"));
    expect(exported.municipalities).toEqual(c.municipalities);
    expect(Object.keys(exported.sectors)).toEqual(c.sectors.map((s) => s.key));
    const code = String(load("leads-asturias.json").nodes.find((n) => n.name === "Procesar")!.parameters.jsCode);
    expect(code).toContain("Cangas de Onís");
    expect(code).toContain("$getWorkflowStaticData");
  });

  it("los .json están al día con el generador", () => {
    const before = files.map((f) => readFileSync(path.join(DIR, f), "utf8"));
    execFileSync("python3", [path.join(DIR, "generar.py")], { stdio: "ignore" });
    expect(files.map((f) => readFileSync(path.join(DIR, f), "utf8"))).toEqual(before);
  });
});
