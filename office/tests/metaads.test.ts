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
    // Solo leer, planificar/pedir y crear EN PAUSA lo aprobado; nada para activar ni cambiar presupuestos
    expect(Object.getOwnPropertyNames(AgencyMetaAds.prototype).sort()).toEqual(["analyze", "brief", "call", "constructor", "createApproved", "planCampaign", "platformMode", "requestCampaign", "status"]);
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

describe("modo plataforma (multiempresa)", () => {
  let server: Server;
  let url = "";
  const calls: { path: string; token: string | undefined; body: Record<string, unknown> }[] = [];
  let failCreate = false;
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as Record<string, unknown>;
        calls.push({ path: req.url ?? "", token: req.headers["x-meta-token"] as string | undefined, body });
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/meta-ads/t/plan-campaign") {
          res.end(JSON.stringify({ status: "LISTO", spec: { campaign: { name: "LEADS_ES", status: "PAUSED" } }, spec_hash: "abc123def4567890",
            summary: { campaign: "LEADS_ES", objective: "OUTCOME_LEADS", daily_budget: 40, currency: "EUR", adsets: ["A"], ads: ["X", "Y"], warnings: [] } }));
        } else if (req.url === "/api/meta-ads/t/create") {
          if (failCreate) { res.statusCode = 422; res.end(JSON.stringify({ detail: "Invalid OAuth access token" })); return; }
          res.end(JSON.stringify({ status: "CREADO_EN_PAUSA", campaign_id: "cmp_9" }));
        } else { res.statusCode = 404; res.end("{}"); }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.close(); });

  const tenantEngine = () => {
    const connectors = { ...buildConnectors(), metaAds: new AgencyMetaAds(url, "clave", { token: "TOKEN_EMPRESA", account: { ad_account_id: "act_7", account_name: "Clínica" } }) };
    return new Engine({ adapter: new MemoryAdapter(), connectors, rng: createRng(1), mode: "simulation" });
  };

  it("Jarvis pide la campaña: queda como decisión CRÍTICA (nunca se auto-resuelve) y viaja la cuenta y el token de la empresa", async () => {
    const e = tenantEngine();
    const t = TOOLS.find((x) => x.name === "meta_ads_solicitar_campana")!;
    const ctx = { engine: e, actions: [] as { tool: string; summary: string }[], proposals: [] };
    const r = await t.run({ producto: "Recepcionista IA", url: "https://a.es", presupuesto_diario_eur: 40, valor_cliente_eur: 1900 }, ctx) as { status: string; decisionId: string };
    expect(r.status).toBe("PENDIENTE_APROBACION");
    const plan = calls.find((c) => c.path === "/api/meta-ads/t/plan-campaign")!;
    expect(plan.token).toBe("TOKEN_EMPRESA");
    expect(plan.body.account).toMatchObject({ ad_account_id: "act_7" });
    await e.setPolicy({ autoResolveMaxRisk: "high", autoResolveAfterTicks: 0 });
    await e.runTicks(5);
    const dec = await e.store.read((d) => d.decisions.find((x) => x.id === r.decisionId)!);
    expect(dec).toMatchObject({ risk: "critical", status: "pending" });
    expect(calls.some((c) => c.path === "/api/meta-ads/t/create")).toBe(false);
  });

  it("si Meta falla al crear, la decisión sigue pendiente; al aprobar se crea en pausa con quién aprobó", async () => {
    const e = tenantEngine();
    const plan = await (e.connectors.metaAds.planCampaign!({ product: "x", link: "https://a.es", daily_budget: 40, aov: 100 }));
    const dec = await e.requestMetaCampaign(plan, "Jarvis");
    failCreate = true;
    await expect(e.resolve(dec.id, "create", "", "ana@empresa.es")).rejects.toThrow(/OAuth/);
    expect(await e.store.read((d) => d.decisions.find((x) => x.id === dec.id)!.status)).toBe("pending");
    failCreate = false;
    await e.resolve(dec.id, "create", "", "ana@empresa.es");
    const done = await e.store.read((d) => d.decisions.find((x) => x.id === dec.id)!);
    expect(done.status).toBe("resolved");
    expect(done.resolution?.note).toMatch(/EN PAUSA.*cmp_9/);
    const create = calls.filter((c) => c.path === "/api/meta-ads/t/create").at(-1)!;
    expect(create.body).toMatchObject({ spec_hash: "abc123def4567890", approved_by: "ana@empresa.es" });
    // Descartar no llama a Meta
    const n = calls.length;
    const d2 = await e.requestMetaCampaign({ ...plan, spec_hash: "otrohash00000000" }, "Jarvis");
    await e.resolve(d2.id, "discard");
    expect(calls.length).toBe(n);
  });
});

