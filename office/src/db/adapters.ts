import { promises as fs } from "node:fs";
import path from "node:path";

import type { OfficeData } from "@/domain/types";

/**
 * Adaptador de persistencia. El motor trabaja en memoria (un único escritor)
 * y vuelca los cambios a través de este contrato.
 */
export interface PersistenceAdapter {
  readonly kind: "json" | "postgres" | "memory";
  load(): Promise<Partial<OfficeData> | null>;
  save(data: OfficeData, meta: SaveMeta): Promise<void>;
  /** Borra todo lo persistido (reinicio). */
  clear(): Promise<void>;
}

export interface SaveMeta {
  /** Leads con updatedAt posterior a esta marca han cambiado desde el último guardado. */
  since: string;
  /** Eventos nuevos desde el último guardado. */
  newEvents: OfficeData["events"];
  deletedBrainIds: string[];
  /** Leads cerrados que salieron de la memoria activa (Postgres los mueve a archivo, no los borra). */
  archivedLeadIds: string[];
}

/** Máximo de eventos que se conservan en memoria / fichero JSON. */
export const EVENT_RETENTION = 3000;

// ---------------------------------------------------------------- memoria (tests)

export class MemoryAdapter implements PersistenceAdapter {
  readonly kind = "memory" as const;
  snapshot: OfficeData | null = null;
  async load() { return this.snapshot ? structuredClone(this.snapshot) : null; }
  async save(data: OfficeData) { this.snapshot = structuredClone(data); }
  async clear() { this.snapshot = null; }
}

// ---------------------------------------------------------------- JSON (por defecto)

export class JsonFileAdapter implements PersistenceAdapter {
  readonly kind = "json" as const;
  constructor(private readonly file: string) {}

  async load(): Promise<Partial<OfficeData> | null> {
    let text: string;
    try {
      text = await fs.readFile(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    try {
      return JSON.parse(text) as Partial<OfficeData>;
    } catch {
      // Fichero corrupto (p.ej. disco lleno a mitad de escritura antigua): se aparta y se empieza de cero.
      const backup = `${this.file}.corrupt-${Date.now()}`;
      await fs.rename(this.file, backup);
      console.error(`[store] ${this.file} no es JSON válido; copia guardada en ${backup}`);
      return null;
    }
  }

  async save(data: OfficeData): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ ...data, events: data.events.slice(-EVENT_RETENTION) }));
    await fs.rename(tmp, this.file); // escritura atómica
  }

  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }
}

// ---------------------------------------------------------------- PostgreSQL / Supabase

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS office_docs (
    collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (collection, id));
  CREATE TABLE IF NOT EXISTS office_events (
    id text PRIMARY KEY, tick integer NOT NULL, ts timestamptz NOT NULL, agent_id text NOT NULL,
    type text NOT NULL, message text NOT NULL, payload jsonb, cost_usd double precision, tokens integer);
  CREATE INDEX IF NOT EXISTS office_events_agent_idx ON office_events (agent_id, ts DESC);`;

/**
 * Guarda cada entidad como documento JSONB (colección + id) y los eventos en
 * una tabla de solo-inserción (auditoría completa sin límite de retención).
 * Los leads archivados pasan a la colección "leads_archive" (no se borran).
 * Válido para Supabase: usa la cadena de conexión del pooler en DATABASE_URL.
 */
export class PostgresAdapter implements PersistenceAdapter {
  readonly kind = "postgres" as const;
  private ready: Promise<import("pg").Pool> | null = null;
  private closed = false;
  /**
   * @param schema esquema de PostgreSQL de este espacio de trabajo (aislamiento por empresa).
   *               "public" mantiene la instalación de una sola empresa.
   */
  constructor(private readonly url: string, private readonly schema = "public") {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error(`Esquema no válido: ${schema}`);
  }

  /** Cualifica las tablas con el esquema del espacio de trabajo. */
  private q(sql: string): string {
    return sql.replace(/\boffice_(docs|events)(_agent_idx)?\b/g, (_m, t: string, idx?: string) =>
      idx ? `office_${t}${idx}` : `"${this.schema}".office_${t}`);
  }

  private db(): Promise<import("pg").Pool> {
    this.ready ??= (async () => {
      const pool = await sharedPool(this.url);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`);
      await pool.query(this.q(SCHEMA));
      return pool;
    })().catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  /** Libera el pool compartido cuando ningún adaptador lo usa. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.ready) { this.ready = null; await releasePool(this.url); }
  }

  /** Elimina todos los datos del espacio de trabajo (baja de la empresa, RGPD). */
  async drop(): Promise<void> {
    const db = await this.db();
    if (this.schema === "public") await db.query(this.q("DROP TABLE IF EXISTS office_docs, office_events"));
    else await db.query(`DROP SCHEMA IF EXISTS "${this.schema}" CASCADE`);
    this.ready = null;
  }

  async load(): Promise<Partial<OfficeData> | null> {
    const db = await this.db();
    const { rows } = await db.query<{ collection: string; data: unknown }>(
      this.q("SELECT collection, data FROM office_docs WHERE collection <> 'leads_archive'"));
    if (!rows.length) return null;
    const by = (c: string) => rows.filter((r) => r.collection === c).map((r) => r.data);
    const meta = (by("meta")[0] ?? {}) as Partial<Pick<OfficeData, "policy" | "counters" | "suppression" | "jarvis" | "reports">>;
    const ev = await db.query(this.q("SELECT * FROM office_events ORDER BY ts DESC, tick DESC LIMIT $1"), [EVENT_RETENTION]);
    const leads = (by("leads") as OfficeData["leads"]).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      agents: by("agents") as OfficeData["agents"],
      brain: (by("brain") as OfficeData["brain"]).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      leads,
      decisions: (by("decisions") as OfficeData["decisions"]).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.createdTick - b.createdTick),
      experiments: (by("experiments") as OfficeData["experiments"]).sort((a, b) => a.startedTick - b.startedTick),
      sources: by("sources") as OfficeData["sources"],
      policy: meta.policy, counters: meta.counters, suppression: meta.suppression ?? [], jarvis: meta.jarvis, reports: meta.reports,
      // Orden estable: tick de alta y luego el id (tiempo + contador; se ignora el sufijo aleatorio)
      clients: (by("clients") as OfficeData["clients"]).sort((a, b) => a.wonTick - b.wonTick || a.id.slice(0, -4).localeCompare(b.id.slice(0, -4))),
      events: ev.rows.reverse().map((r) => ({
        id: r.id, tick: r.tick, timestamp: new Date(r.ts).toISOString(), agentId: r.agent_id, type: r.type,
        message: r.message, payload: r.payload ?? undefined, costUsd: r.cost_usd ?? undefined, tokens: r.tokens ?? undefined,
      })),
    } as Partial<OfficeData>;
  }

  async save(data: OfficeData, meta: SaveMeta): Promise<void> {
    const db = await this.db();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Upsert por lotes: una sola sentencia por colección
      const upsert = async (collection: string, docs: { id: string }[]) => {
        if (!docs.length) return;
        await client.query(this.q(
          `INSERT INTO office_docs (collection, id, data)
           SELECT $1, x->>'id', x FROM jsonb_array_elements($2::jsonb) AS x
           ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`),
          [collection, JSON.stringify(docs)]);
      };
      await upsert("agents", data.agents);
      await upsert("brain", data.brain);
      await upsert("experiments", data.experiments);
      await upsert("sources", data.sources);
      await upsert("leads", data.leads.filter((l) => l.updatedAt > meta.since));
      await upsert("meta", [{ id: "meta", policy: data.policy, counters: data.counters, suppression: data.suppression, jarvis: data.jarvis, reports: data.reports } as never]);
      await upsert("clients", data.clients);
      // Decisiones: se sincroniza el conjunto exacto (la autonomía poda las resueltas antiguas)
      await upsert("decisions", data.decisions);
      await client.query(this.q("DELETE FROM office_docs WHERE collection='decisions' AND NOT (id = ANY($1))"), [data.decisions.map((x) => x.id)]);
      if (meta.deletedBrainIds.length) {
        await client.query(this.q("DELETE FROM office_docs WHERE collection='brain' AND id = ANY($1)"), [meta.deletedBrainIds]);
      }
      if (meta.archivedLeadIds.length) {
        await client.query(this.q(
          `INSERT INTO office_docs (collection, id, data)
             SELECT 'leads_archive', id, data FROM office_docs WHERE collection='leads' AND id = ANY($1)
           ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data`), [meta.archivedLeadIds]);
        await client.query(this.q("DELETE FROM office_docs WHERE collection='leads' AND id = ANY($1)"), [meta.archivedLeadIds]);
      }
      if (meta.newEvents.length) {
        await client.query(this.q(
          `INSERT INTO office_events (id, tick, ts, agent_id, type, message, payload, cost_usd, tokens)
           SELECT e.id, e.tick, e."timestamp", e."agentId", e.type, e.message, e.payload, e."costUsd", e.tokens
           FROM jsonb_to_recordset($1::jsonb) AS e(id text, tick int, "timestamp" timestamptz, "agentId" text, type text,
             message text, payload jsonb, "costUsd" double precision, tokens int)
           ON CONFLICT (id) DO NOTHING`), [JSON.stringify(meta.newEvents)]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async clear(): Promise<void> {
    const db = await this.db();
    await db.query(this.q("TRUNCATE office_docs, office_events"));
  }
}

// Un pool por cadena de conexión, compartido por todos los espacios de trabajo (con recuento de uso)
const g = globalThis as unknown as { __pgPools?: Map<string, { pool: Promise<import("pg").Pool>; refs: number }> };
async function sharedPool(url: string): Promise<import("pg").Pool> {
  g.__pgPools ??= new Map();
  let entry = g.__pgPools.get(url);
  if (!entry) {
    entry = { refs: 0, pool: import("pg").then(({ Pool }) => new Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) })) };
    g.__pgPools.set(url, entry);
  }
  entry.refs += 1;
  return entry.pool;
}
async function releasePool(url: string): Promise<void> {
  const entry = g.__pgPools?.get(url);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs <= 0) { g.__pgPools!.delete(url); await (await entry.pool).end(); }
}

/** Adaptador de un espacio de trabajo: fichero propio en JSON o esquema propio en PostgreSQL. */
export function adapterForWorkspace(workspaceId: string): PersistenceAdapter {
  if (!/^[a-z0-9_]{3,40}$/.test(workspaceId)) throw new Error("Identificador de espacio no válido");
  const driver = process.env.STORAGE_DRIVER ?? "json";
  if (driver === "postgres") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("STORAGE_DRIVER=postgres requiere DATABASE_URL");
    return new PostgresAdapter(url, `ws_${workspaceId}`);
  }
  if (driver === "memory") return new MemoryAdapter();
  return new JsonFileAdapter(path.join(dataDir(), "workspaces", `${workspaceId}.json`));
}

export function dataDir(): string {
  return process.env.DATA_DIR ?? (process.env.DATA_FILE ? path.dirname(process.env.DATA_FILE) : path.join(process.cwd(), "data"));
}

export function adapterFromEnv(): PersistenceAdapter {
  const driver = process.env.STORAGE_DRIVER ?? "json";
  if (driver === "postgres") {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("STORAGE_DRIVER=postgres requiere DATABASE_URL");
    return new PostgresAdapter(url);
  }
  if (driver === "memory") return new MemoryAdapter();
  return new JsonFileAdapter(process.env.DATA_FILE ?? path.join(process.cwd(), "data", "office.json"));
}
