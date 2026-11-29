import { buildAgents, defaultPolicy, seedBrain } from "@/domain/catalog";
import type { AgentEvent, OfficeData } from "@/domain/types";

import { EVENT_RETENTION, type PersistenceAdapter } from "./adapters";

export function todayKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function createInitialData(now = new Date().toISOString()): OfficeData {
  return {
    version: 1,
    agents: buildAgents(now),
    brain: seedBrain(now),
    leads: [],
    events: [],
    decisions: [],
    experiments: [],
    sources: [
      { id: "google-places", name: "Google Places API", active: true, quality: 0.97, leads: 0, sent: 0, bounces: 0, openedTick: 0 },
      { id: "registro-mercantil", name: "Registro mercantil (BORME)", active: true, quality: 0.9, leads: 0, sent: 0, bounces: 0, openedTick: 0 },
      { id: "inbound-web", name: "Formularios inbound", active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: 0 },
    ],
    policy: defaultPolicy(),
    counters: { tick: 0, day: todayKey(), sentToday: 0, costTodayUsd: 0, tokensToday: 0, costTotalUsd: 0 },
    suppression: [],
  };
}

/**
 * Almacén en memoria con un único escritor. Todas las mutaciones (ticks del motor
 * y acciones de la API) pasan por `mutate`, que las serializa con un mutex:
 * nunca hay dos escrituras simultáneas sobre el mismo lead o agente.
 */
export class Store {
  private data: OfficeData | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private lastSaved = new Date(0).toISOString();
  private savedEventCount = 0;
  private deletedBrain: string[] = [];

  constructor(private readonly adapter: PersistenceAdapter) {}

  get adapterKind() { return this.adapter.kind; }

  private async ensure(): Promise<OfficeData> {
    if (!this.data) {
      this.data = (await this.adapter.load()) ?? createInitialData();
      this.savedEventCount = this.data.events.length;
    }
    return this.data;
  }

  /** Lectura (no bloquea a otros lectores; espera a que acabe la mutación en curso). */
  async read<T>(fn: (d: Readonly<OfficeData>) => T): Promise<T> {
    await this.chain.catch(() => undefined);
    return fn(await this.ensure());
  }

  /** Mutación exclusiva + guardado. */
  mutate<T>(fn: (d: OfficeData) => T | Promise<T>): Promise<T> {
    const run = async () => {
      const d = await this.ensure();
      const result = await fn(d);
      if (d.events.length > EVENT_RETENTION * 1.5) {
        const drop = d.events.length - EVENT_RETENTION;
        d.events.splice(0, drop);
        this.savedEventCount = Math.max(0, this.savedEventCount - drop);
      }
      await this.flush(d);
      return result;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  markBrainDeleted(id: string) { this.deletedBrain.push(id); }

  private async flush(d: OfficeData) {
    const since = this.lastSaved;
    const now = new Date().toISOString();
    const newEvents: AgentEvent[] = d.events.slice(this.savedEventCount);
    await this.adapter.save(d, { since, newEvents, deletedBrainIds: this.deletedBrain });
    this.lastSaved = now;
    this.savedEventCount = d.events.length;
    this.deletedBrain = [];
  }

  /** Reinicia a los datos semilla (útil en demo). */
  reset(): Promise<void> {
    return this.mutate((d) => {
      const fresh = createInitialData();
      for (const id of d.brain.map((b) => b.id)) this.deletedBrain.push(id);
      Object.assign(d, fresh);
      this.savedEventCount = 0;
    });
  }
}
