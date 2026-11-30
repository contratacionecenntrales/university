// Módulo de Meta Ads en la oficina: conector simulado (cuenta DEMO), conector real contra el backend y Jarvis.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { AgencyMetaAds } from "@/connectors/live";
import { MockMetaAds } from "@/connectors/mock";
import { MemoryAdapter } from "@/db/adapters";
import { askJarvis, LocalJarvis } from "@/jarvis/jarvis";
import { TOOLS } from "@/jarvis/tools";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

const engine = () => new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });

describe("conector simulado", () => {
  it("devuelve la cuenta DEMO marcada como demo y nunca encola campañas", async () => {
    const m = new MockMetaAds();
    const a = await m.analyze();
    expect(a.demo).toBe(true);
    expect(a.summary.account.account_name).toMatch(/DEMO/);
    expect(a.decision_counts.PAUSAR).toBeGreaterThan(0);
    const r = await m.requestCampaign({ product: "x", link: "https://x.es", daily_budget: 20, aov: 100 });
    expect(r).toMatchObject({ queued: false, status: "SIMULADO" });
  });

  it("no hay ninguna herramienta para crear, activar o cambiar presupuestos en Meta", () => {
    const names = TOOLS.map((t) => t.name).filter((n) => n.startsWith("meta_ads"));
    expect(names.sort()).toEqual(["meta_ads_analizar", "meta_ads_solicitar_campana"]);
    expect(Object.getOwnPropertyNames(MockMetaAds.prototype).sort()).toEqual(["analyze", "constructor", "requestCampaign", "status"]);
    expect(Object.getOwnPropertyNames(AgencyMetaAds.prototype).sort()).toEqual(["analyze", "call", "constructor", "requestCampaign", "status"]);
  });
});

describe("conector real contra el backend Python", () => {
  let server: Server;
  let url = "";
  const calls: { path: string; key: string | undefined; body: unknown }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        calls.push({ path: req.url ?? "", key: req.headers["x-api-key"] as string | undefined, body: JSON.parse(raw || "{}") });
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/meta-ads/analyze") res.end(JSON.stringify({ demo: false, decision_counts: { ESCALAR: 1 }, summary: {
          account: { account_name: "Real", currency: "EUR" }, period: { since: "2026-11-01", until: "2026-11-07" },
          kpis: { spend: { value: 100 }, cpa: { value: 10, delta: -5 } }, alerts: [], note: "n",
          decisions: [{ name: "AD1", decision: "ESCALAR", spend: 100, cpa: 10, roas: 3, reasons: ["CPA bajo"], proposed_action: "Escalar 20%" }] } }));
        else if (req.url === "/api/meta-ads/campaign-request") res.end(JSON.stringify({ queued: true, status: "PENDIENTE_APROBACION", approval_id: 7, summary: { campaign: "LEADS_ES" } }));
        else { res.statusCode = 422; res.end(JSON.stringify({ detail: "brief no válido" })); }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.close(); });

  it("analiza y encola con la API key; los errores del backend llegan legibles", async () => {
    const m = new AgencyMetaAds(url + "/", "k1");
    expect(m.status()).toMatchObject({ id: "metaads", mode: "live" });
    expect((await m.analyze()).summary.account.account_name).toBe("Real");
    const r = await m.requestCampaign({ product: "Recepcionista IA", link: "https://a.es", daily_budget: 40, aov: 1900 });
    expect(r).toMatchObject({ queued: true, approval_id: 7 });
    const req = calls.find((c) => c.path === "/api/meta-ads/campaign-request")!;
    expect(req.key).toBe("k1");
    expect(req.body).toMatchObject({ brief: { product: "Recepcionista IA", business_type: "leads", currency: "EUR", daily_budget: 40 }, requested_by: "jarvis-oficina" });
    // @ts-expect-error ruta inexistente para probar el error
    await expect(m.call("nada", {})).rejects.toThrow(/422.*brief no válido/);
  });

  it("modo real: se usa el conector del backend si AGENCY_API_URL y AGENCY_API_KEY están definidas", () => {
    process.env.OFFICE_MODE = "live"; process.env.AGENCY_API_URL = url; process.env.AGENCY_API_KEY = "k1";
    try { expect(buildConnectors().metaAds).toBeInstanceOf(AgencyMetaAds); }
    finally { delete process.env.OFFICE_MODE; delete process.env.AGENCY_API_URL; delete process.env.AGENCY_API_KEY; }
    expect(buildConnectors().metaAds).toBeInstanceOf(MockMetaAds);
  });
});

describe("Jarvis y Meta Ads", () => {
  it("responde cómo van los anuncios (avisa de que es la cuenta demo)", async () => {
    const r = await askJarvis(engine(), "¿Cómo van los anuncios de Meta?", new LocalJarvis());
    expect(r.reply).toMatch(/DEMO/);
    expect(r.reply).toMatch(/Pausaría: /);
    expect(r.reply).toMatch(/CPA/);
  });
  it("crear campaña: explica qué necesita y que nace en pausa", async () => {
    const r = await askJarvis(engine(), "Crea una campaña en Facebook", new LocalJarvis());
    expect(r.reply).toMatch(/EN PAUSA/);
  });
  it("la herramienta de campaña registra la acción y en simulación no encola nada", async () => {
    const e = engine();
    const t = TOOLS.find((x) => x.name === "meta_ads_solicitar_campana")!;
    const ctx = { engine: e, actions: [] as { tool: string; summary: string }[], proposals: [] };
    const r = await t.run({ producto: "Recepcionista IA", url: "https://a.es", presupuesto_diario_eur: 40, valor_cliente_eur: 1900 }, ctx);
    expect(r).toMatchObject({ queued: false, status: "SIMULADO" });
    expect(ctx.actions[0]!.summary).toMatch(/simulada/);
  });
});
