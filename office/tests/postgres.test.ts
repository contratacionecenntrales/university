// Adaptador PostgreSQL/Supabase contra una base real. Se ejecuta si TEST_DATABASE_URL está definida.
import { afterAll, describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { PostgresAdapter } from "@/db/adapters";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";
import { weeklyReport } from "@/orchestrator/growth";
import { closeDeal } from "@/orchestrator/money";
import { globalMetrics } from "@/orchestrator/snapshot";

import { checkInvariants } from "./invariants";

const URL = process.env.TEST_DATABASE_URL;
const adapters: PostgresAdapter[] = [];
const mk = () => { const a = new PostgresAdapter(URL!); adapters.push(a); return a; };
const engine = (a: PostgresAdapter, seed = 1) => new Engine({ adapter: a, connectors: buildConnectors(), rng: createRng(seed), mode: "simulation" });

afterAll(async () => { for (const a of adapters) await a.close(); });

describe.skipIf(!URL)("PostgresAdapter (base de datos real)", () => {
  it("guarda y recupera el estado completo; el reinicio vuelve al estado semilla", async () => {
    const a1 = mk();
    await a1.clear();
    const e1 = engine(a1);
    await e1.runTicks(80);
    const before = await e1.store.read((d) => structuredClone(d));

    const e2 = engine(mk());
    const after = await e2.store.read((d) => structuredClone(d));
    expect(after.counters.tick).toBe(80);
    expect(after.leads.length).toBe(before.leads.length);
    expect(after.leads.map((l) => l.id).sort()).toEqual(before.leads.map((l) => l.id).sort());
    expect(after.brain.length).toBe(before.brain.length);
    expect(after.agents.map((a) => a.metrics.tasksTotal)).toEqual(before.agents.map((a) => a.metrics.tasksTotal));
    expect(after.decisions.map((x) => x.id).sort()).toEqual(before.decisions.map((x) => x.id).sort());
    expect(after.experiments.length).toBe(before.experiments.length);
    expect(after.sources.length).toBe(before.sources.length);
    expect(after.suppression.sort()).toEqual(before.suppression.sort());
    expect(after.events.length).toBe(before.events.length);
    expect(globalMetrics(after)).toEqual(globalMetrics(before));
    expect(checkInvariants(after)).toEqual([]);

    // el motor recargado sigue trabajando sobre la misma base
    await e2.runTicks(20);
    expect(await e2.store.read((d) => d.counters.tick)).toBe(100);

    await e2.reset();
    // tras reiniciar queda persistido el estado semilla (tick 0, sin leads ni eventos)
    const fresh = await mk().load();
    expect(fresh?.counters?.tick).toBe(0);
    expect(fresh?.leads).toEqual([]);
    expect(fresh?.events).toEqual([]);
  }, 60_000);

  it("guarda fichas de cliente, bajas e informes semanales; el reinicio los borra", async () => {
    const a1 = mk();
    await a1.clear();
    const e1 = engine(a1, 4);
    await e1.runTicks(30);
    await e1.store.mutate((d) => {
      const ls = d.leads.slice(0, 2);
      for (const l of ls) { l.stage = "won"; closeDeal(d, l, new Date().toISOString()); }
      d.clients[1]!.health = 33;
      weeklyReport({ d, tick: d.counters.tick, now: new Date().toISOString(), rng: createRng(1), connectors: buildConnectors(), mode: "simulation", work: new Map() });
    });
    await e1.runTicks(1);
    const before = await e1.store.read((d) => structuredClone(d));
    const after = await mk().load();
    expect(after?.clients?.map((c) => [c.id, c.health, c.status])).toEqual(before.clients.map((c) => [c.id, c.health, c.status]));
    expect(after?.reports?.map((r) => r.text)).toEqual(before.reports.map((r) => r.text));
    expect(after?.counters?.money).toEqual(before.counters.money);
    await e1.reset();
    const fresh = await mk().load();
    expect(fresh?.clients ?? []).toEqual([]);
    expect(fresh?.reports ?? []).toEqual([]);
  }, 60_000);

  it("archiva leads (los mueve, no los borra), poda decisiones y conserva toda la auditoría de eventos", async () => {
    const a = mk();
    await a.clear();
    const e = engine(a, 7);
    await e.setPolicy({ maxActiveLeads: 150, autoResolveMaxRisk: "medium" });
    await e.runTicks(500);
    const d = await e.store.read((x) => structuredClone(x));
    const archivedCount = Object.values(d.counters.archived).reduce((x, y) => x + (y ?? 0), 0);
    expect(archivedCount).toBeGreaterThan(0);

    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: URL });
    try {
      const n = async (q: string) => Number((await pool.query(q)).rows[0].n);
      expect(await n("SELECT count(*) AS n FROM office_docs WHERE collection='leads'")).toBe(d.leads.length);
      expect(await n("SELECT count(*) AS n FROM office_docs WHERE collection='leads_archive'")).toBe(archivedCount);
      expect(await n("SELECT count(*) AS n FROM office_docs WHERE collection='decisions'")).toBe(d.decisions.length);
      // la tabla de eventos guarda TODO (en memoria solo se retienen los últimos 3000)
      const evDb = await n("SELECT count(*) AS n FROM office_events");
      expect(evDb).toBeGreaterThanOrEqual(d.events.length);
      expect(evDb).toBeGreaterThan(3000);
      // los datos de un lead son JSON consultable
      const r = await pool.query("SELECT data->>'company' AS c FROM office_docs WHERE collection='leads' LIMIT 1");
      expect(typeof r.rows[0].c).toBe("string");
    } finally {
      await pool.end();
    }

    const reloaded = await engine(mk(), 7).store.read((x) => structuredClone(x));
    expect(reloaded.leads.length).toBe(d.leads.length);
    expect(checkInvariants(reloaded)).toEqual([]);
  }, 120_000);

  it("borrar una entrada del Shared Brain se refleja en la base", async () => {
    const a = mk();
    await a.clear();
    const e = engine(a);
    const entry = await e.brainAdd({ category: "rule", title: "Temporal", content: "x" });
    await e.brainDelete(entry.id);
    const reloaded = await engine(mk()).store.read((d) => d.brain.map((b) => b.id));
    expect(reloaded).not.toContain(entry.id);
  });
});

describe.skipIf(!URL)("multiempresa en PostgreSQL", () => {
  it("cada espacio en su propio esquema: datos aislados y baja completa", async () => {
    const { PostgresAdapter: PA } = await import("@/db/adapters");
    const a = new PA(URL!, "ws_prueba_a");
    const b = new PA(URL!, "ws_prueba_b");
    await a.drop().catch(() => undefined); await b.drop().catch(() => undefined);
    const ea = new Engine({ adapter: new PA(URL!, "ws_prueba_a"), connectors: buildConnectors(), rng: createRng(1), mode: "simulation" });
    await ea.runTicks(40);
    const leadsA = await ea.store.read((d) => d.leads.length);
    expect(leadsA).toBeGreaterThan(0);
    // B no ve nada de A
    expect(await b.load()).toBeNull();
    expect((await a.load())?.leads?.length).toBe(leadsA);
    await a.drop();
    expect(await new PA(URL!, "ws_prueba_a").load()).toBeNull();
    await b.drop();
    await a.close(); await b.close();
    expect(() => new PA(URL!, "ws_malo; DROP TABLE x")).toThrow(/Esquema no válido/);
  }, 60_000);

  it("la plataforma (usuarios, espacios, credenciales cifradas) persiste en PostgreSQL", async () => {
    const { PostgresPlatformPersistence, PlatformStore } = await import("@/platform/store");
    const { Platform } = await import("@/platform/service");
    process.env.PLATFORM_SECRET = "p".repeat(40);
    const p1 = new Platform(new PlatformStore(new PostgresPlatformPersistence(URL!)));
    const email = `pg${Date.now()}@empresa.test`;
    const r = await p1.signup({ email, name: "Ana Pg", password: "clave-segura-1", company: "PG SL", kind: "live" });
    const ctx = await p1.access((await p1.session(r.token))!, null, "configure");
    await p1.saveCredentials(ctx, { emailWebhookUrl: "https://n8n.empresa.es/email", outboundToken: "secreto-123456" });
    const p2 = new Platform(new PlatformStore(new PostgresPlatformPersistence(URL!)));
    expect(await p2.session(r.token)).not.toBeNull();
    expect((await p2.credentials(r.workspace.id)).outboundToken).toBe("secreto-123456");
  }, 60_000);
});
