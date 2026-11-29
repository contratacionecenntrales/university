import { promises as fs } from "node:fs";
import path from "node:path";

import type { OfficeData } from "@/domain/types";

/**
 * Adaptador de persistencia. El motor trabaja en memoria (un único escritor)
 * y vuelca los cambios a través de este contrato.
 */
export interface PersistenceAdapter {
  readonly kind: "json" | "postgres" | "memory";
  load(): Promise<OfficeData | null>;
  save(data: OfficeData, meta: SaveMeta): Promise<void>;
}

export interface SaveMeta {
  /** Leads con updatedAt posterior a esta marca han cambiado desde el último guardado. */
  since: string;
  /** Eventos nuevos desde el último guardado. */
  newEvents: OfficeData["events"];
  deletedBrainIds: string[];
}

/** Máximo de eventos que se conservan en memoria / fichero JSON. */
export const EVENT_RETENTION = 3000;

// ---------------------------------------------------------------- memoria (tests)

export class MemoryAdapter implements PersistenceAdapter {
  readonly kind = "memory" as const;
  snapshot: OfficeData | null = null;
  async load() { return this.snapshot ? structuredClone(this.snapshot) : null; }
  async save(data: OfficeData) { this.snapshot = structuredClone(data); }
}

// ---------------------------------------------------------------- JSON (por defecto)

export class JsonFileAdapter implements PersistenceAdapter {
  readonly kind = "json" as const;
  constructor(private readonly file: string) {}

  async load(): Promise<OfficeData | null> {
    try {
      return JSON.parse(await fs.readFile(this.file, "utf8")) as OfficeData;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async save(data: OfficeData): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ ...data, events: data.events.slice(-EVENT_RETENTION) }));
    await fs.rename(tmp, this.file); // escritura atómica
  }
}

// ---------------------------------------------------------------- PostgreSQL / Supabase

/**
 * Guarda cada entidad como documento JSONB (colección + id) y los eventos en
 * una tabla de solo-inserción (auditoría completa sin límite de retención).
 * Válido para Supabase: usa la cadena de conexión del pooler en DATABASE_URL.
 */
export class PostgresAdapter implements PersistenceAdapter {
  readonly kind = "postgres" as const;
  private pool: import("pg").Pool | null = null;
  constructor(private readonly url: string) {}

  private async db() {
    if (!this.pool) {
      const { Pool } = await import("pg");
      this.pool = new Pool({ connectionString: this.url, max: 4 });
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS office_docs (
          collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (collection, id));
        CREATE TABLE IF NOT EXISTS office_events (
          id text PRIMARY KEY, tick integer NOT NULL, ts timestamptz NOT NULL, agent_id text NOT NULL,
          type text NOT NULL, message text NOT NULL, payload jsonb, cost_usd double precision, tokens integer);
        CREATE INDEX IF NOT EXISTS office_events_agent_idx ON office_events (agent_id, ts DESC);`);
    }
    return this.pool;
  }

  async load(): Promise<OfficeData | null> {
    const db = await this.db();
    const { rows } = await db.query<{ collection: string; data: unknown }>("SELECT collection, data FROM office_docs");
    if (!rows.length) return null;
    const by = (c: string) => rows.filter((r) => r.collection === c).map((r) => r.data);
    const meta = (by("meta")[0] ?? {}) as Pick<OfficeData, "policy" | "counters" | "suppression">;
    const ev = await db.query("SELECT * FROM office_events ORDER BY ts DESC LIMIT $1", [EVENT_RETENTION]);
    return {
      version: 1,
      agents: by("agents") as OfficeData["agents"],
      brain: by("brain") as OfficeData["brain"],
      leads: by("leads") as OfficeData["leads"],
      decisions: by("decisions") as OfficeData["decisions"],
      experiments: by("experiments") as OfficeData["experiments"],
      sources: by("sources") as OfficeData["sources"],
      policy: meta.policy, counters: meta.counters, suppression: meta.suppression ?? [],
      events: ev.rows.reverse().map((r) => ({
        id: r.id, tick: r.tick, timestamp: new Date(r.ts).toISOString(), agentId: r.agent_id, type: r.type,
        message: r.message, payload: r.payload ?? undefined, costUsd: r.cost_usd ?? undefined, tokens: r.tokens ?? undefined,
      })),
    };
  }

  async save(data: OfficeData, meta: SaveMeta): Promise<void> {
    const db = await this.db();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const upsert = async (collection: string, docs: { id: string }[]) => {
        for (const d of docs) {
          await client.query(
            `INSERT INTO office_docs (collection, id, data) VALUES ($1,$2,$3)
             ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
            [collection, d.id, JSON.stringify(d)]);
        }
      };
      await upsert("agents", data.agents);
      await upsert("brain", data.brain);
      await upsert("decisions", data.decisions);
      await upsert("experiments", data.experiments);
      await upsert("sources", data.sources);
      await upsert("leads", data.leads.filter((l) => l.updatedAt > meta.since));
      await upsert("meta", [{ id: "meta", policy: data.policy, counters: data.counters, suppression: data.suppression } as never]);
      if (meta.deletedBrainIds.length) {
        await client.query("DELETE FROM office_docs WHERE collection='brain' AND id = ANY($1)", [meta.deletedBrainIds]);
      }
      for (const e of meta.newEvents) {
        await client.query(
          `INSERT INTO office_events (id, tick, ts, agent_id, type, message, payload, cost_usd, tokens)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
          [e.id, e.tick, e.timestamp, e.agentId, e.type, e.message, e.payload ? JSON.stringify(e.payload) : null,
            e.costUsd ?? null, e.tokens ?? null]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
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
