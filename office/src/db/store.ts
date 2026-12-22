import { buildAgents, defaultPolicy, seedBrain } from "@/domain/catalog";
import type { AgentEvent, OfficeData } from "@/domain/types";
import { takeArchived } from "@/orchestrator/autonomy";

import { EVENT_RETENTION, type PersistenceAdapter } from "./adapters";

const DEFAULT_SOURCES: OfficeData["sources"] = [
  { id: "google-places", name: "Google Places API", active: true, quality: 0.97, leads: 0, sent: 0, bounces: 0, openedTick: 0 },
  { id: "registro-mercantil", name: "Registro mercantil (BORME)", active: true, quality: 0.9, leads: 0, sent: 0, bounces: 0, openedTick: 0 },
  { id: "inbound-web", name: "Formularios inbound", active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: 0 },
];

export function emptyMoney(): OfficeData["counters"]["money"] {
  return { recurringCash: 0, churned: 0, saved: 0, deposits: 0, testimonials: 0, annualPrepaid: 0, inbound: 0,
    clients: 0, cash: 0, mrr: 0, mrrCost: 0, setupGross: 0, ltgp: 0, upsells: 0, downsells: 0, referrals: 0, reactivated: 0, reminders: 0, noShows: 0, speedSum: 0, speedCount: 0 };
}

export function createInitialData(now = new Date().toISOString(), opts: { kind?: "demo" | "live" } = {}): OfficeData {
  return {
    version: 1,
    agents: buildAgents(now),
    brain: seedBrain(now),
    leads: [],
    events: [],
    decisions: [],
    experiments: [],
    // Espacio real: sin fuentes de ejemplo; aparecen al conectar una fuente o recibir leads
    sources: opts.kind === "live" ? [] : structuredClone(DEFAULT_SOURCES),
    policy: defaultPolicy(),
    counters: {
      tick: 0, day: "sim-0", sentToday: 0, costTodayUsd: 0, tokensToday: 0, costTotalUsd: 0,
      healthResetTick: 0, cooldowns: {}, lastLeadFetchAt: null, lastSummaryAt: null, archived: {},
      funnel: {}, money: emptyMoney(), bySource: {}, bySector: {}, offerTest: null,
      weekStart: { week: 0, days: 0, clients: 0, cash: 0, mrr: 0, churned: 0 },
    },
    suppression: [],
    jarvis: { messages: [], proposals: [] },
    clients: [],
    reports: [],
  };
}

/**
 * Completa datos guardados por versiones anteriores (campos nuevos, agentes nuevos del catálogo)
 * sin perder lo existente. Idempotente.
 */
export function migrate(raw: Partial<OfficeData>, now = new Date().toISOString()): OfficeData {
  const base = createInitialData(now);
  const d = { ...base, ...raw } as OfficeData;
  d.version = 1;
  d.policy = { ...base.policy, ...(raw.policy ?? {}), thresholds: { ...base.policy.thresholds, ...(raw.policy?.thresholds ?? {}) },
    timing: { ...base.policy.timing, ...(raw.policy?.timing ?? {}) },
    economics: { ...base.policy.economics, ...(raw.policy?.economics ?? {}) },
    growth: { ...base.policy.growth, ...(raw.policy?.growth ?? {}) },
    handoff: { ...base.policy.handoff, ...(raw.policy?.handoff ?? {}) },
    compliance: { ...base.policy.compliance, ...(raw.policy?.compliance ?? {}) },
    acquisition: { monthlySpendEur: { ...(raw.policy?.acquisition?.monthlySpendEur ?? {}) } },
    goals: { ...base.policy.goals, ...(raw.policy?.goals ?? {}) },
    network: { ...base.policy.network, ...(raw.policy?.network ?? {}) } };
  d.counters = { ...base.counters, ...(raw.counters ?? {}) };
  d.counters.cooldowns ??= {};
  d.counters.archived ??= {};
  d.counters.funnel ??= {};
  d.counters.money = { ...emptyMoney(), ...(raw.counters?.money ?? {}) };
  d.counters.bySource ??= {};
  d.counters.bySector ??= {};
  d.counters.offerTest ??= null;
  d.counters.weekStart ??= { week: 0, days: 0, clients: 0, cash: 0, mrr: 0, churned: 0 };
  d.clients = (raw.clients ?? []).map((c) => ({ ...c, fitScore: c.fitScore ?? 75, daysActive: c.daysActive ?? 0, guarantee: c.guarantee ?? false }));
  d.reports = raw.reports ?? [];
  d.sources = raw.sources?.length ? raw.sources : base.sources;
  d.leads = (raw.leads ?? []).map((l) => ({ ...l, lastTouchAt: l.lastTouchAt ?? null, metadata: l.metadata ?? {}, history: l.history ?? [] }));
  d.events = raw.events ?? [];
  d.decisions = raw.decisions ?? [];
  d.experiments = raw.experiments ?? [];
  d.suppression = raw.suppression ?? [];
  d.brain = raw.brain ?? base.brain;
  d.jarvis = { messages: raw.jarvis?.messages ?? [], proposals: raw.jarvis?.proposals ?? [] };
  // Agentes: se conservan los guardados (métricas, pausas) y se añaden los nuevos del catálogo.
  // Posición, zona y textos vienen siempre del catálogo (pueden cambiar entre versiones).
  const saved = new Map((raw.agents ?? []).map((a) => [a.id, a]));
  d.agents = base.agents.map((def) => {
    const s = saved.get(def.id);
    if (!s) return def;
    return { ...def, ...s, position: def.position, zone: def.zone, name: def.name, role: def.role, kind: def.kind,
      metrics: { ...def.metrics, ...s.metrics, kpiLabel: def.metrics.kpiLabel } };
  });
  return d;
}

/**
 * Almacén en memoria con un único escritor. Todas las mutaciones (ticks del motor
 * y acciones de la API) pasan por `mutate`, que las serializa con un mutex:
 * nunca hay dos escrituras simultáneas sobre el mismo lead o agente.
 */
export class Store {
  private data: OfficeData | null = null;
  private loading: Promise<OfficeData> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private lastSaved = new Date(0).toISOString();
  private savedEventCount = 0;
  private deletedBrain: string[] = [];

  constructor(private readonly adapter: PersistenceAdapter, private readonly seed: "demo" | "live" = "demo") {}

  get adapterKind() { return this.adapter.kind; }

  /** Carga única aunque lleguen varias peticiones a la vez en el arranque. */
  private ensure(): Promise<OfficeData> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= (async () => {
      const raw = await this.adapter.load();
      const d = raw ? migrate(raw) : createInitialData(undefined, { kind: this.seed });
      this.data = d;
      this.savedEventCount = d.events.length;
      return d;
    })().catch((e) => { this.loading = null; throw e; });
    return this.loading;
  }

  /**
   * Lectura. No espera a la mutación en curso: en modo real un tick puede tardar
   * (llamadas a webhooks) y la interfaz no debe congelarse. JS es monohilo, así que
   * se lee un estado coherente entre dos pasos del tick.
   */
  async read<T>(fn: (d: Readonly<OfficeData>) => T): Promise<T> {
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
    await this.adapter.save(d, { since, newEvents, deletedBrainIds: this.deletedBrain, archivedLeadIds: takeArchived(d) });
    this.lastSaved = now;
    this.savedEventCount = d.events.length;
    this.deletedBrain = [];
  }

  /** Reinicia a los datos semilla (útil en demo). Borra también lo persistido. */
  reset(): Promise<void> {
    return this.mutate(async (d) => {
      await this.adapter.clear();
      Object.assign(d, createInitialData(undefined, { kind: this.seed }));
      this.savedEventCount = 0;
      this.lastSaved = new Date(0).toISOString();
      this.deletedBrain = [];
    });
  }
}
