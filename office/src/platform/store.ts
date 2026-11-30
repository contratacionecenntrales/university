// Almacén de la plataforma (usuarios, espacios, sesiones...). Un único escritor con mutex, como el motor.
// Persistencia: JSON atómico (DATA_DIR/platform.json) o PostgreSQL (esquema "platform").
import { promises as fs } from "node:fs";
import path from "node:path";

import { dataDir } from "@/db/adapters";

import { emptyPlatform, type PlatformData } from "./types";

const AUDIT_MAX = 20_000;

export interface PlatformPersistence {
  load(): Promise<PlatformData | null>;
  save(d: PlatformData): Promise<void>;
}

export class MemoryPlatformPersistence implements PlatformPersistence {
  data: PlatformData | null = null;
  async load() { return this.data ? structuredClone(this.data) : null; }
  async save(d: PlatformData) { this.data = structuredClone(d); }
}

export class JsonPlatformPersistence implements PlatformPersistence {
  constructor(private readonly file: string) {}
  async load(): Promise<PlatformData | null> {
    try { return JSON.parse(await fs.readFile(this.file, "utf8")) as PlatformData; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e; // fichero corrupto: mejor parar que arrancar sin usuarios
    }
  }
  async save(d: PlatformData) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(d), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }
}

export class PostgresPlatformPersistence implements PlatformPersistence {
  private ready: Promise<import("pg").Pool> | null = null;
  constructor(private readonly url: string) {}
  private db() {
    this.ready ??= (async () => {
      const { Pool } = await import("pg");
      const pool = new Pool({ connectionString: this.url, max: 3 });
      await pool.query(`CREATE SCHEMA IF NOT EXISTS platform;
        CREATE TABLE IF NOT EXISTS platform.state (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());`);
      return pool;
    })().catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }
  async load() {
    const { rows } = await (await this.db()).query<{ data: PlatformData }>("SELECT data FROM platform.state WHERE id = 'main'");
    return rows[0]?.data ?? null;
  }
  async save(d: PlatformData) {
    await (await this.db()).query(
      "INSERT INTO platform.state (id, data) VALUES ('main', $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
      [JSON.stringify(d)]);
  }
}

export function platformPersistenceFromEnv(): PlatformPersistence {
  const driver = process.env.STORAGE_DRIVER ?? "json";
  if (driver === "postgres") {
    if (!process.env.DATABASE_URL) throw new Error("STORAGE_DRIVER=postgres requiere DATABASE_URL");
    return new PostgresPlatformPersistence(process.env.DATABASE_URL);
  }
  if (driver === "memory") return new MemoryPlatformPersistence();
  return new JsonPlatformPersistence(path.join(dataDir(), "platform.json"));
}

export class PlatformStore {
  private data: PlatformData | null = null;
  private loading: Promise<PlatformData> | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly persistence: PlatformPersistence = platformPersistenceFromEnv()) {}

  private ensure(): Promise<PlatformData> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= (async () => {
      const raw = await this.persistence.load();
      this.data = { ...emptyPlatform(), ...(raw ?? {}) };
      return this.data;
    })().catch((e) => { this.loading = null; throw e; });
    return this.loading;
  }

  async read<T>(fn: (d: Readonly<PlatformData>) => T): Promise<T> {
    return structuredClone(fn(await this.ensure()));
  }

  mutate<T>(fn: (d: PlatformData) => T | Promise<T>): Promise<T> {
    const run = async () => {
      const d = await this.ensure();
      const before = JSON.stringify(d);
      try {
        const out = await fn(d);
        if (d.audit.length > AUDIT_MAX) d.audit.splice(0, d.audit.length - AUDIT_MAX);
        await this.persistence.save(d);
        return structuredClone(out);
      } catch (e) {
        // Todo o nada: si la operación falla a medias, se restaura el estado anterior
        this.data = JSON.parse(before) as PlatformData;
        throw e;
      }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }
}
