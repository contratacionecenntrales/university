// Un motor por espacio de trabajo: datos propios (fichero o esquema), conectores con las credenciales de la
// empresa y límites de su plan. Se cargan bajo demanda y los que tienen el piloto automático siguen en marcha.
import { buildWorkspaceConnectors, type WorkspaceCredentials } from "@/connectors";
import { adapterForWorkspace, PostgresAdapter } from "@/db/adapters";
import { Engine } from "@/orchestrator/engine";
import { aggregate, type Contribution, type NetworkInsights } from "@/orchestrator/network";
import { usage } from "@/orchestrator/usage";

import { PLANS, workspaceUsable } from "./plans";
import { getPlatform, type Platform } from "./service";
import type { Workspace } from "./types";

interface Entry { engine: Engine; boot: Promise<void> }

const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "principal";

export class EngineRegistry {
  private entries = new Map<string, Entry>();
  constructor(private readonly platform: Platform) {}

  async get(ws: Workspace): Promise<Engine> {
    let e = this.entries.get(ws.id);
    if (!e) {
      const engine = new Engine({
        adapter: adapterForWorkspace(ws.id),
        connectors: buildWorkspaceConnectors(ws.kind, {}),
        mode: ws.kind === "demo" ? "simulation" : "live",
        seed: ws.kind === "demo" ? "demo" : "live",
      });
      const entry: Entry = { engine, boot: this.configure(engine, ws) };
      e = entry;
      this.entries.set(ws.id, entry);
      // Si el arranque falla (base de datos caída...), se descarta para reintentar en la próxima petición
      entry.boot.catch(() => { if (this.entries.get(ws.id) === entry) this.entries.delete(ws.id); });
    }
    await e.boot;
    return e.engine;
  }

  /** Aplica credenciales, límites del plan y estado de la suscripción al motor. */
  private async configure(engine: Engine, ws: Workspace): Promise<void> {
    let creds: WorkspaceCredentials = {};
    if (ws.kind === "live") {
      try { creds = await this.platform.credentials(ws.id); } catch (e) {
        // Sin credenciales legibles (¿cambió PLATFORM_SECRET?): el espacio carga con los canales sin conectar
        console.error(`[plataforma] no se pueden descifrar las credenciales del espacio ${ws.id} (¿ha cambiado PLATFORM_SECRET?)`, (e as Error).message);
      }
    }
    await engine.setConnectors(buildWorkspaceConnectors(ws.kind, creds, { platformAi: PLANS[ws.plan].aiIncluded }));
    const plan = PLANS[ws.plan];
    engine.limits = {
      maxDailySends: ws.kind === "live" ? plan.maxDailySends : null,
      // Tope mensual solo para la IA que paga la plataforma (con clave propia, la empresa paga su consumo)
      monthlyCostUsd: ws.kind === "live" && plan.aiIncluded && !creds.anthropicApiKey ? plan.aiBudgetUsdMonth : null,
    };
    await engine.store.mutate((d) => {
      if (ws.kind === "live") {
        // El plan pone el techo de envíos diarios
        d.policy.dailySendCap = Math.min(d.policy.dailySendCap, PLANS[ws.plan].maxDailySends);
        // Fuentes de leads declaradas por la empresa (solo si hay una fuente conectada)
        if (creds.leadsWebhookUrl) {
          const wanted = (ws.profile.leadSources?.length ? ws.profile.leadSources : ["principal"]).map((n) => ({ id: slug(n), name: n }));
          for (const s of wanted) {
            if (!d.sources.some((x) => x.id === s.id)) d.sources.push({ ...s, active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: d.counters.tick });
          }
        }
      }
    });
    if (workspaceUsable(ws).ok) await engine.resume();
    else engine.stop();
  }

  /** Tras cambiar credenciales, plan o suspensión. */
  async refresh(workspaceId: string): Promise<void> {
    const e = this.entries.get(workspaceId);
    if (!e) return;
    await e.boot.catch(() => undefined);
    const ws = await this.platform.store.read((d) => d.workspaces.find((w) => w.id === workspaceId) ?? null);
    if (!ws) { await this.drop(workspaceId); return; }
    e.boot = this.configure(e.engine, ws);
    await e.boot;
  }

  /** Detiene el motor y borra los datos del espacio (baja de la empresa). */
  async drop(workspaceId: string): Promise<void> {
    const e = this.entries.get(workspaceId);
    e?.engine.stop();
    this.entries.delete(workspaceId);
    const adapter = adapterForWorkspace(workspaceId);
    if ("drop" in adapter) { await (adapter as PostgresAdapter).drop(); await (adapter as PostgresAdapter).close(); } else await adapter.clear();
  }

  /** Arranque del servidor: reanuda los espacios con el piloto automático activo. */
  async bootAll(): Promise<void> {
    const list = await this.platform.store.read((d) => d.workspaces);
    for (const ws of list) {
      if (!workspaceUsable(ws).ok) continue;
      try { await this.get(ws); } catch (err) { console.error(`[plataforma] no se pudo cargar el espacio ${ws.id}`, err); }
    }
  }

  /** Uso del mes de un espacio cargado (para la consola y la facturación). */
  async usageOf(workspaceId: string) {
    const e = this.entries.get(workspaceId);
    if (!e) return null;
    await e.boot.catch(() => undefined);
    return e.engine.store.read((d) => ({ current: structuredClone(usage(d as never)), history: structuredClone(d.counters.usageHistory ?? []), limits: { ...e.engine.limits } }));
  }

  /** Último informe semanal de un espacio cargado, con reuniones y coste por reunión de la semana. */
  async reportOf(workspaceId: string) {
    const e = this.entries.get(workspaceId);
    if (!e) return null;
    await e.boot.catch(() => undefined);
    return e.engine.store.read((d) => {
      const r = d.reports.at(-1);
      if (!r) return null;
      const meetings = d.counters.funnel.meeting ?? 0;
      const costEur = d.counters.costTotalUsd * d.policy.economics.usdToEur;
      return { id: r.id, week: r.week, text: r.text, newClients: r.newClients, cash: r.cash, mrr: r.mrr, meetings,
        costPerMeetingEur: meetings ? Math.round((costEur / meetings) * 100) / 100 : null };
    });
  }

  /** Interesados listos aún no avisados por email. */
  async pendingHandoffs(workspaceId: string) {
    const e = this.entries.get(workspaceId);
    if (!e) return [];
    await e.boot.catch(() => undefined);
    return e.engine.store.read((d) => d.leads.filter((l) => l.handoff?.status === "ready" && !l.handoff.notifiedAt).map((l) => ({
      leadId: l.id, company: l.company, sector: l.sector, city: l.city, contact: l.contact, phone: l.phone, email: l.email,
      replyText: l.handoff!.replyText, brief: structuredClone(l.handoff!.brief),
    })));
  }

  async markHandoffNotified(workspaceId: string, leadIds: string[]) {
    const e = this.entries.get(workspaceId);
    if (!e || !leadIds.length) return;
    const ids = new Set(leadIds);
    await e.engine.store.mutate((d) => { const now = new Date().toISOString(); for (const l of d.leads) if (l.handoff && ids.has(l.id)) l.handoff.notifiedAt = now; });
  }

  /** Red anónima: junta las aportaciones de los espacios reales que comparten y reparte el agregado a todos.
   * Solo se publican celdas con al menos K_MIN empresas distintas. */
  async refreshNetwork(now = new Date()): Promise<NetworkInsights> {
    const list = await this.platform.store.read((d) => d.workspaces.filter((w) => w.kind === "live" && workspaceUsable(w).ok));
    const engines: Engine[] = [];
    for (const ws of list) { try { engines.push(await this.get(ws)); } catch { /* un espacio caído no frena la red */ } }
    const contribs = (await Promise.all(engines.map((e) => e.networkContribution().catch(() => null)))).filter((c): c is Contribution => c !== null);
    const n = aggregate(contribs, now.toISOString());
    for (const e of engines) await e.setNetwork(n).catch((err) => console.error("[plataforma] red", err));
    return n;
  }

  /** Para pruebas y la consola: espacios cargados en memoria. */
  loaded(): string[] { return [...this.entries.keys()]; }
}

const g = globalThis as unknown as { __engines?: EngineRegistry };
export function getEngines(): EngineRegistry {
  g.__engines ??= new EngineRegistry(getPlatform());
  return g.__engines;
}
