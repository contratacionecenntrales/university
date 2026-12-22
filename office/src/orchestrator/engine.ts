// Motor: singleton en el proceso del servidor. Ejecuta ticks (piloto automático o bajo
// demanda), serializa mutaciones a través del Store y notifica a los suscriptores (SSE).
import { addEntry, contextFor, deleteEntry, updateEntry, type BrainInput } from "@/brain/shared-brain";
import { AgentReply } from "@/agents/schemas";
import { buildConnectors, connectorStatuses, officeMode, type Connectors } from "@/connectors";
import { adapterFromEnv, type PersistenceAdapter } from "@/db/adapters";
import { Store } from "@/db/store";
import type { MetaAdsPlan } from "@/connectors/types";
import type { Campaign } from "@/campaigns/asturias";
import { updateHandoffIn } from "@/agents/campaign";
import { upsertByTitle } from "@/brain/shared-brain";
import type { AutonomyPolicy, Decision, HandoffStatus, Lead, OfficeSnapshot, PolicyPatch } from "@/domain/types";
import { createRng, type Rng, uid } from "@/lib/sim";
import type { InboundForm } from "@/lib/schemas";
import { logDirector, touchHuman } from "./goals";
import { type CallLog, type CallOutcome, OBJECTIONS, recordCall } from "./calls";

const OUTCOME_LABEL: Record<CallOutcome, string> = { won: "ganado", visit: "visita", interested: "interesado", later: "más adelante", no: "no", no_answer: "no contesta" };
import { applySignal, completeTask, type SignalKind } from "./retention";
import { applyNetwork, contribution, type Contribution, type NetworkInsights } from "./network";

const CALL_TO_STATUS: Record<CallOutcome, HandoffStatus | null> = { won: "won", visit: "visit", interested: "called", later: "later", no: "lost", no_answer: null };

const EMERGENCY = "Parada de emergencia";

import { applyCallOutcome, registerReply } from "@/agents/behaviors";
import { countFunnel, createDecision, moveLead, pauseAgent, resumeAgent, type TickCtx } from "./context";
import { churnClient, closeDeal } from "./money";
import { track } from "./usage";
import { DecisionError, resolveDecision } from "./decisions";
import { buildSnapshot } from "./snapshot";
import { runTick } from "./tick";

type Listener = (s: OfficeSnapshot) => void;

/** Agentes que en modo «llamas tú» hace la persona (se pausan al aplicar una campaña). */
const HUMAN_OWNED = new Set(["caller", "messenger", "scheduler", "closer", "objection_handler"]);

export class Engine {
  readonly store: Store;
  connectors: Connectors;
  /** Límites del plan del espacio de trabajo (los fija la plataforma). */
  limits: { maxDailySends: number | null; monthlyCostUsd: number | null } = { maxDailySends: null, monthlyCostUsd: null };
  readonly mode: "simulation" | "live";
  private rng: Rng;
  private clock: () => Date;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<Listener>();
  private ticking = false;
  private stopped = false;

  constructor(opts: { adapter?: PersistenceAdapter; connectors?: Connectors; rng?: Rng; mode?: "simulation" | "live"; clock?: () => Date;
    /** Datos iniciales: "live" = espacio real sin fuentes de ejemplo. */ seed?: "demo" | "live" } = {}) {
    this.clock = opts.clock ?? (() => new Date());
    this.store = new Store(opts.adapter ?? adapterFromEnv(), opts.seed ?? "demo");
    this.connectors = opts.connectors ?? buildConnectors();
    this.mode = opts.mode ?? officeMode();
    this.rng = opts.rng ?? createRng();
  }

  // ------------------------------------------------------------ campaña y entrega a humano

  /**
   * Aplica una campaña: playbook en el Shared Brain, secuencia de emails, fuentes por sector (en demostración),
   * modo «llamas tú» (los interesados reales se entregan con su ficha de visita) y pausa de los agentes que
   * harían ese trabajo por su cuenta (llamadas, WhatsApp, agenda y cierre).
   */
  async applyCampaign(c: Campaign, opts: { signature?: string; dailySendCap?: number } = {}): Promise<void> {
    const max = this.limits.maxDailySends;
    const cap = Math.min(opts.dailySendCap ?? 40, max ?? Infinity);
    await this.store.mutate((d) => {
      const now = this.clock().toISOString();
      const camp: Campaign = { ...structuredClone(c), ...(opts.signature?.trim() ? { signature: opts.signature.trim().slice(0, 600) } : {}) };
      d.campaign = camp;
      touchHuman(d, now, `Campaña aplicada: ${camp.name}`);
      d.policy.handoff = { ...d.policy.handoff, enabled: true };
      d.policy.dailySendCap = cap;
      upsertByTitle(d, { category: "rule", priority: 5, title: `Campaña: ${camp.name}`, tags: ["campaña", camp.region],
        content: `Oferta: ${camp.offer.name}. ${camp.offer.promise} Llamada a la acción: ${camp.offer.cta}. Región: ${camp.region} ` +
          `(${camp.municipalities.length} municipios). Un lead está LISTO si: ${camp.readyCriteria.join("; ")}. Los listos se entregan a una persona con ficha de visita; nadie más les escribe ni les llama.`,
        scope: "all" }, "jarvis", now);
      for (const sc of camp.sectors) {
        upsertByTitle(d, { category: "knowledge", priority: 4, title: `Playbook: ${sc.label}`, tags: ["campaña", sc.key],
          content: `Dolores: ${sc.pains.join("; ")}. Ganchos: ${sc.hooks.join(" | ")}. Idea concreta: ${sc.ideas.join(" | ")}. ` +
            `Objeciones: ${sc.objections.map((o) => `«${o.q}» → ${o.a}`).join(" | ")}`,
          scope: ["hooks", "copywriter", "sequencer", "intent", "handoff"] }, "jarvis", now);
      }
      // Fuentes por sector: en demostración las simula el Prospector; en real las sirve tu flujo de n8n
      if (this.mode === "simulation") {
        d.sources = camp.sectors.map((sc) => ({ id: sc.key, name: `Google Maps · ${sc.label}`, active: true, quality: 0.92, leads: 0, sent: 0, bounces: 0, openedTick: d.counters.tick }));
      }
      // Asuntos nuevos para el A/B (el Copywriter los redacta para esta campaña)
      for (const e of d.experiments) if (e.status === "running") e.status = "decided";
      for (const a of d.agents) {
        if (HUMAN_OWNED.has(a.id) && !a.pausedBy) { a.pausedBy = "human"; a.pausedReason = "Modo «llamas tú»: los interesados te llegan a ti con su ficha"; }
      }
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId: "director", type: "learning", message: `Campaña aplicada: ${camp.name}` });
      d.jarvis.messages.push({ id: uid("jmsg"), role: "jarvis", at: now,
        text: `Campaña «${camp.name}» en marcha: ${camp.sectors.length} sectores en ${camp.municipalities.length} municipios, secuencia de ${camp.steps.length} emails y hasta ${cap} envíos al día. Solo te pasaré los interesados reales, con su ficha de visita.` });
    });
    await this.broadcast();
  }

  /** La persona actualiza un interesado: llamado, visita, ganado, más adelante (vuelve a nutrición) o descartado. */
  /** Registra una llamada a un interesado: se analiza y el desenlace mueve la ficha (ganado, visita, más adelante…). */
  async logCall(leadId: string, input: { outcome: CallOutcome; transcript: string; durationSec?: number | null }, by: string): Promise<CallLog> {
    const log = await this.store.mutate((d) => {
      const lead = d.leads.find((l) => l.id === leadId);
      if (!lead?.handoff) throw new Error("Interesado no encontrado");
      return structuredClone(recordCall(d, lead, { ...input, by, now: this.clock().toISOString() }));
    });
    const status = CALL_TO_STATUS[input.outcome];
    const objs = log.analysis.objections.map((o) => OBJECTIONS.find((x) => x.id === o)?.label ?? o);
    const note = `📞 Llamada: ${OUTCOME_LABEL[input.outcome]}${objs.length ? ` · objeciones: ${objs.join(", ")}` : ""}${log.analysis.nextStep ? ` · siguiente paso: ${log.analysis.nextStep}` : ""}`;
    await this.updateHandoff(leadId, { ...(status ? { status } : {}), note: note.slice(0, 1000) }, by);
    return log;
  }

  /** Cierra una tarea de cliente (llamada de éxito o ampliación) con su resultado real. */
  async completeClientTask(clientId: string, taskId: string, result: "done" | "sold" | "declined" | "no_answer", by: string): Promise<void> {
    await this.store.mutate((d) => {
      const c = d.clients.find((x) => x.id === clientId);
      if (!c) throw new Error("Cliente no encontrado");
      const now = this.clock().toISOString();
      completeTask(d, c, taskId, result, now);
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId: "closer", type: "task", message: `${c.company}: tarea cerrada por ${by} (${result})` });
    });
    await this.broadcast();
  }

  /** Aportación anónima de este espacio a la red (null si no comparte o es una demo). */
  async networkContribution(): Promise<Contribution | null> {
    if (this.mode !== "live") return null;
    return this.store.read((d) => (d.policy.network?.share === false ? null : contribution(d)));
  }

  async setNetwork(n: NetworkInsights): Promise<void> {
    await this.store.mutate((d) => applyNetwork(d, n, this.clock().toISOString()));
    await this.broadcast();
  }

  async updateHandoff(leadId: string, patch: { status?: HandoffStatus; note?: string; visitAt?: string | null }, by: string): Promise<void> {
    const toCrm = await this.store.mutate((d) => {
      const lead = d.leads.find((l) => l.id === leadId);
      if (!lead?.handoff) throw new Error("Interesado no encontrado");
      const ctx = { d, tick: d.counters.tick, now: this.clock().toISOString(), rng: this.rng, connectors: this.connectors, mode: this.mode, work: new Map() } as TickCtx;
      updateHandoffIn(ctx, lead, patch, by);
      if (patch.status === "won" && lead.stage !== "won") {
        moveLead(ctx, lead, "won", "handoff", `ganado por ${by}`);
        closeDeal(d, lead, ctx.now);
        lead.metadata.crmPending = true;
      } else if (patch.status === "lost" && lead.stage !== "lost") {
        moveLead(ctx, lead, "lost", "handoff", `descartado por ${by}`);
      } else if (patch.status === "later") {
        // Vuelve a la nutrición: el agente le escribirá pasado el plazo de reactivación
        lead.metadata.softLost = true;
        lead.metadata.lostTick = ctx.tick;
        lead.metadata.lostAt = ctx.now;
        lead.metadata.handoffLater = ctx.now;
        moveLead(ctx, lead, "lost", "handoff", `más adelante (${by}): vuelve a nutrición`);
        delete lead.handoff;
      }
      return takeCrmPending(d);
    });
    await this.flushCrm(toCrm);
    await this.broadcast();
  }

  /**
   * Meta Ads en modo plataforma: deja la campaña auditada como decisión CRÍTICA (nunca se resuelve sola).
   * Solo una persona puede aprobarla; entonces se crea en pausa en Meta.
   */
  async requestMetaCampaign(plan: MetaAdsPlan, requestedBy: string): Promise<Decision> {
    if (plan.status !== "LISTO" || !plan.spec || !plan.spec_hash) throw new Error("La campaña no ha pasado la auditoría");
    const spec = plan.spec, specHash = plan.spec_hash, s = plan.summary;
    return this.store.mutate((d) => {
      const ctx = { d, tick: d.counters.tick, now: this.clock().toISOString(), rng: this.rng, connectors: this.connectors, mode: this.mode, work: new Map() };
      const dec = createDecision(ctx, {
        agentId: "strategist", kind: "approve", risk: "critical", dedupeKey: `meta-${specHash.slice(0, 12)}`,
        title: `Crear en Meta (en pausa): ${s.campaign ?? "campaña"}`,
        context: `${s.objective ?? ""} · ${s.daily_budget ?? "?"} ${s.currency ?? ""}/día · ${(s.adsets ?? []).length} conjuntos · ${(s.ads ?? []).length} anuncios. ` +
          `Pedida por ${requestedBy}. Se crea TODO en pausa: la activas tú en Ads Manager.` + (s.warnings?.length ? ` Avisos: ${s.warnings.slice(0, 3).join(" · ")}` : ""),
        options: [
          { id: "create", label: "Crear en pausa", description: "Crear la campaña en Meta, todo en PAUSED", recommended: true, action: { type: "meta_ads_create", spec, specHash } },
          { id: "discard", label: "Descartar", description: "No crear nada", action: { type: "noop" } },
        ],
      });
      return structuredClone(dec);
    });
  }

  /** Sustituye los conectores (al cambiar las credenciales del espacio de trabajo) y avisa a la interfaz. */
  async setConnectors(c: Connectors): Promise<void> {
    this.connectors = c;
    await this.broadcast();
  }

  /** Detiene el bucle (espacio suspendido, eliminado o descargado de memoria). */
  stop(): void {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  /** Permite volver a arrancar el bucle tras stop() (p. ej. al reactivar un espacio suspendido). */
  resume(): Promise<void> {
    this.stopped = false;
    return this.syncLoop();
  }

  // ------------------------------------------------------------ ticks

  /** Ejecuta un tick. Si ya hay uno en curso, no se solapa (lock). */
  async tick(): Promise<{ ran: boolean; tick: number }> {
    if (this.ticking) return { ran: false, tick: await this.store.read((d) => d.counters.tick) };
    this.ticking = true;
    try {
      const t = await this.store.mutate(async (d) => (await runTick(d, { rng: this.rng, connectors: this.connectors, mode: this.mode, now: this.clock(), limits: this.limits })).tick);
      await this.broadcast();
      return { ran: true, tick: t };
    } finally {
      this.ticking = false;
    }
  }

  async runTicks(n: number): Promise<void> {
    for (let i = 0; i < n; i++) await this.tick();
  }

  /** Arranca el bucle si la política tiene el piloto automático activo. */
  async syncLoop(): Promise<void> {
    const policy = await this.store.read((d) => d.policy);
    if (this.stopped) return;
    if (policy.autopilot && !this.timer) this.schedule(policy.tickMs);
    if (!policy.autopilot && this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  private schedule(ms: number) {
    this.timer = setTimeout(async () => {
      try { await this.tick(); } catch (e) { console.error("[engine] tick falló", e); }
      const p = await this.store.read((d) => d.policy);
      this.timer = null;
      if (p.autopilot && !this.stopped) this.schedule(p.tickMs);
    }, ms);
  }

  get running(): boolean { return this.timer !== null; }

  // ------------------------------------------------------------ lectura / suscripción

  async snapshot(): Promise<OfficeSnapshot> {
    return this.store.read((d) => structuredClone(buildSnapshot(d, this.mode, connectorStatuses(this.connectors))));
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Notifica a las interfaces conectadas (p. ej. tras una respuesta de Jarvis). */
  broadcastNow(): Promise<void> { return this.broadcast(); }

  private async broadcast() {
    if (!this.listeners.size) return;
    const s = await this.snapshot();
    for (const fn of this.listeners) { try { fn(s); } catch { /* cliente desconectado */ } }
  }

  // ------------------------------------------------------------ comandos

  async setPolicy(patch: PolicyPatch): Promise<AutonomyPolicy> {
    const max = this.limits.maxDailySends;
    if (max !== null && patch.dailySendCap !== undefined && patch.dailySendCap > max) {
      throw new Error(`Tu plan permite como máximo ${max} envíos al día: amplíalo en Ajustes → Facturación`);
    }
    const p = await this.store.mutate((d) => {
      const t = { ...d.policy.thresholds, ...(patch.thresholds ?? {}) };
      const timing = { ...d.policy.timing, ...(patch.timing ?? {}) };
      const economics = { ...d.policy.economics, ...(patch.economics ?? {}) };
      const growth = { ...d.policy.growth, ...(patch.growth ?? {}) };
      const handoff = { ...d.policy.handoff, ...(patch.handoff ?? {}) };
      const acquisition = { monthlySpendEur: { ...d.policy.acquisition.monthlySpendEur, ...(patch.acquisition?.monthlySpendEur ?? {}) } };
      const goals = { ...d.policy.goals, ...(patch.goals ?? {}) };
      const network = { ...d.policy.network, ...(patch.network ?? {}) };
      if (goals.minDailySendCap > goals.maxDailySendCap) throw new Error("El mínimo de envíos diarios no puede superar el máximo");
      d.policy = { ...d.policy, ...patch, thresholds: t, timing, economics, growth, handoff, acquisition, goals, network };
      touchHuman(d, this.clock().toISOString(), `Cambio de política: ${Object.keys(patch).join(", ")}`);
      d.policy.tickMs = Math.min(60_000, Math.max(250, d.policy.tickMs));
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: new Date().toISOString(), agentId: "director", type: "system",
        message: `Política actualizada: ${Object.keys(patch).join(", ")}` });
      return d.policy;
    });
    await this.syncLoop();
    await this.broadcast();
    return p;
  }

  /**
   * El responsable autoriza (o retira) el email en frío en un país cuya ley pide consentimiento previo.
   * Queda registrado quién y cuándo; al autorizar se liberan los leads retenidos, al retirar se vuelven a revisar.
   */
  async setColdEmailAck(country: string, enabled: boolean, by: string): Promise<void> {
    const c = country.toUpperCase();
    await this.store.mutate((d) => {
      const now = this.clock().toISOString();
      const acks = { ...d.policy.compliance.coldEmailAck };
      if (enabled) acks[c] = { by, at: now }; else delete acks[c];
      d.policy.compliance = { ...d.policy.compliance, coldEmailAck: acks };
      for (const l of d.leads) if (l.metadata.legalHold) delete l.metadata.legalHold;
      touchHuman(d, now, `Email en frío ${enabled ? "autorizado" : "retirado"} en ${c}`);
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId: "director", type: "system",
        message: enabled ? `Email en frío autorizado en ${c} por ${by} (bajo su responsabilidad)` : `Email en frío desactivado en ${c} por ${by}` });
    });
    await this.broadcast();
  }

  async resolve(decisionId: string, optionId: string, note = "", actor = "humano"): Promise<void> {
    // Campañas de Meta: se crean (en pausa) ANTES de dar la decisión por resuelta. Si Meta falla, sigue pendiente.
    const action = await this.store.read((d) => {
      const dec = d.decisions.find((x) => x.id === decisionId && x.status === "pending");
      return structuredClone(dec?.options.find((o) => o.id === optionId)?.action ?? null);
    });
    if (action?.type === "meta_ads_create") {
      const meta = this.connectors.metaAds;
      if (!meta.createApproved) throw new DecisionError("Meta Ads no está conectado en modo plataforma");
      const r = await meta.createApproved(action.spec, action.specHash, actor);
      note = [note, `Creada en Meta EN PAUSA (${r.status ?? "ok"}${r.campaign_id ? `, campaña ${r.campaign_id}` : ""}). Actívala en Ads Manager.`].filter(Boolean).join(" · ");
      await this.store.mutate((d) => {
        d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: this.clock().toISOString(), agentId: "strategist", type: "task",
          message: `Campaña de Meta creada en pausa por ${actor}${r.campaign_id ? ` (${r.campaign_id})` : ""}` });
      });
    }
    const toCrm = await this.store.mutate((d) => {
      const title = d.decisions.find((x) => x.id === decisionId)?.title ?? decisionId;
      resolveDecision(d, decisionId, optionId, "human", note);
      touchHuman(d, this.clock().toISOString(), `Decisión resuelta por ${actor}: ${title}`);
      refreshStatuses(d);
      return takeCrmPending(d);
    });
    await this.flushCrm(toCrm);
    await this.broadcast();
  }

  /** Notifica al CRM los leads marcados (p.ej. ganados por aprobación humana). Fuera del mutex. */
  private async flushCrm(leads: Lead[]): Promise<void> {
    for (const lead of leads) {
      try { await this.connectors.crm.push("won", lead); } catch (e) { console.error("[engine] CRM:", e); }
    }
  }

  /** Parada de emergencia: todos los agentes en pausa y el piloto automático apagado, hasta que una persona lo reanude. */
  async emergencyStop(by: string): Promise<void> {
    await this.store.mutate((d) => {
      const now = this.clock().toISOString();
      d.policy.autopilot = false;
      for (const a of d.agents) if (!a.pausedBy) pauseAgent(d, a.id, "human", EMERGENCY);
      logDirector(d, now, "stop", `Parada de emergencia por ${by}`);
      touchHuman(d, now, `Parada de emergencia por ${by}`, false);
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId: "director", type: "anomaly", message: `Parada de emergencia por ${by}: todos los agentes en pausa` });
      refreshStatuses(d);
    });
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.broadcast();
  }

  /** Reanuda lo que paró la parada de emergencia (no toca otras pausas con su propio motivo). */
  async resumeAfterEmergency(by: string): Promise<number> {
    const n = await this.store.mutate((d) => {
      const now = this.clock().toISOString();
      const stopped = d.agents.filter((a) => a.pausedBy === "human" && a.pausedReason === EMERGENCY);
      for (const a of stopped) resumeAgent(d, a.id);
      touchHuman(d, now, `Reanudado tras la parada por ${by}`);
      refreshStatuses(d);
      return stopped.length;
    });
    await this.broadcast();
    return n;
  }

  async setAgentPaused(agentId: string, paused: boolean, reason = "Pausa manual"): Promise<void> {
    await this.store.mutate((d) => {
      const a = d.agents.find((x) => x.id === agentId);
      if (!a) throw new Error("Agente no encontrado");
      if (paused) pauseAgent(d, agentId, "human", reason); else resumeAgent(d, agentId);
      touchHuman(d, this.clock().toISOString(), `${a.name} ${paused ? "pausado" : "reanudado"} a mano`);
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: new Date().toISOString(), agentId, type: "status_change",
        message: `${a.name} ${paused ? "pausado" : "reanudado"} por humano${paused ? `: ${reason}` : ""}` });
      refreshStatuses(d);
    });
    await this.broadcast();
  }

  /** Chat/instrucción directa a un agente. Opcionalmente la guarda como regla en el Shared Brain. */
  async command(agentId: string, message: string, saveAsRule: boolean): Promise<string> {
    const text = message.trim().slice(0, 2000);
    if (!text) throw new Error("Mensaje vacío");
    // Fase 1 (con mutex): registrar la instrucción y preparar el contexto
    const req = await this.store.mutate((d) => {
      const a = d.agents.find((x) => x.id === agentId);
      if (!a) throw new Error("Agente no encontrado");
      const now = new Date().toISOString();
      if (saveAsRule) addEntry(d, { category: "rule", title: `Instrucción para ${a.name}`, content: text, priority: 4, scope: [agentId] }, "humano", now);
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId, type: "instruction", message: `Humano: ${text}`, payload: { saveAsRule } });
      const recent = d.events.filter((e) => e.agentId === agentId).slice(-12).map((e) => `- ${e.message}`).join("\n");
      return {
        system: `${a.systemPrompt}\nReglas propias: ${a.baseRules.join("; ")}\n\n${contextFor(d, agentId)}\n\n` +
          "Respondes a tu responsable humano en español, breve y concreto. No puedes saltarte políticas; si piden algo fuera de política, explica que se gestiona en la bandeja de decisiones.",
        prompt: `Estado: ${a.status}. Tarea actual: ${a.currentTask ?? "ninguna"}. KPI ${a.metrics.kpiLabel}: ${a.metrics.kpiValue}.\nActividad reciente:\n${recent}\n\nMensaje: ${text}`,
      };
    });
    await this.broadcast();
    // Fase 2 (sin mutex): la llamada al LLM no bloquea los ticks ni otras acciones
    const r = await this.connectors.llm.complete({ ...req, schema: AgentReply, schemaName: "AgentReply", effort: "low", maxTokens: 1200 });
    // Fase 3 (con mutex): registrar respuesta y coste
    const answer = await this.store.mutate((d) => {
      const a = d.agents.find((x) => x.id === agentId);
      if (!a) throw new Error("Agente no encontrado");
      a.metrics.tokensTotal += r.tokens;
      a.metrics.costUsdTotal += r.costUsd;
      d.counters.costTodayUsd += r.costUsd;
      d.counters.costTotalUsd += r.costUsd;
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: new Date().toISOString(), agentId, type: "chat", message: r.output.answer,
        costUsd: r.costUsd, tokens: r.tokens });
      return r.output.answer;
    });
    await this.broadcast();
    return answer;
  }

  async brainAdd(input: BrainInput) { const e = await this.store.mutate((d) => addEntry(d, input, "humano")); await this.broadcast(); return e; }
  async brainUpdate(id: string, patch: Parameters<typeof updateEntry>[2]) { const e = await this.store.mutate((d) => updateEntry(d, id, patch, "humano")); await this.broadcast(); return e; }
  async brainDelete(id: string) { await this.store.mutate((d) => { deleteEntry(d, id); this.store.markBrainDeleted(id); }); await this.broadcast(); }

  /** Entrada de leads reales (webhook de n8n, Apify, formularios...). */
  async ingestLeads(raw: { company: string; email?: string | null; phone?: string | null; sector?: string; city?: string; contact?: string; website?: string; employees?: number; inbound?: boolean }[], source: string) {
    const res = await this.store.mutate((d) => {
      const now = new Date().toISOString();
      let created = 0, duplicates = 0;
      const emails = new Set(d.leads.map((l) => l.email?.toLowerCase()).filter(Boolean));
      const domainOf = (w?: string | null) => (w ? w.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!.toLowerCase() : null);
      const domains = new Set(d.leads.map((l) => domainOf(l.metadata.website as string | null)).filter(Boolean));
      if (!d.sources.some((s) => s.id === source)) d.sources.push({ id: source, name: source, active: true, quality: 0.9, leads: 0, sent: 0, bounces: 0, openedTick: d.counters.tick });
      for (const r of raw.slice(0, 500)) {
        if (!r.company?.trim()) continue;
        const dom = domainOf(r.website);
        if ((r.email && emails.has(r.email.toLowerCase())) || (dom && domains.has(dom))) { duplicates++; continue; }
        if (r.email) emails.add(r.email.toLowerCase());
        if (dom) domains.add(dom);
        const lead: Lead = {
          id: uid("lead"), company: r.company.trim().slice(0, 160), contact: r.contact ?? "", email: r.email ?? null, phone: r.phone ?? null,
          sector: r.sector ?? "desconocido", city: r.city ?? "", employees: r.employees ?? 0, channel: r.email ? "email" : "phone",
          stage: "sourced", score: 0, source, variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null, lockedBy: null, lockUntilTick: null,
          history: [{ at: now, agentId: "prospector", action: r.inbound ? "inbound" : "ingesta", detail: source }],
          metadata: { website: r.website ?? null, ...(r.inbound ? { inbound: true } : {}) },
          createdAt: now, updatedAt: now,
        };
        d.leads.push(lead);
        track(d, "leads", 1, this.clock().toISOString());
        if (r.inbound) d.counters.money.inbound += 1;
        created++;
      }
      const src = d.sources.find((s) => s.id === source);
      if (src) src.leads += created;
      return { created, duplicates };
    });
    await this.broadcast();
    return res;
  }

  /**
   * Formulario público de auditoría (páginas por sector y ciudad, formulario del espacio, enlaces de referido).
   * Quien lo rellena pide expresamente que le contacten: queda como lead inbound con consentimiento registrado.
   */
  async captureInbound(f: InboundForm): Promise<{ leadId: string; created: boolean; referred: boolean }> {
    const res = await this.store.mutate((d) => {
      const now = this.clock().toISOString();
      const email = f.email?.trim().toLowerCase() || null;
      const referrer = f.ref ? d.leads.find((l) => l.metadata.referralCode === f.ref) : undefined;
      const engine = referrer ? "referido" : "contenido";
      const source = referrer ? "referidos" : "lead-magnet";
      const consent = { consent: true, consentAt: now, consentText: f.consentText.slice(0, 400), inbound: true, engine,
        ...(f.page ? { page: f.page.slice(0, 200) } : {}),
        ...(f.message ? { inboundMessage: f.message.slice(0, 2000) } : {}),
        ...(typeof f.lostEur === "number" ? { calcLostEur: Math.round(f.lostEur) } : {}),
        ...(referrer ? { referredBy: referrer.id } : {}) };
      // Pide que le contacten: lo que dijera antes (baja) queda sustituido por este consentimiento expreso
      d.suppression = d.suppression.filter((x) => x !== email && x !== f.phone);
      const existing = email ? d.leads.find((l) => l.email?.toLowerCase() === email) : undefined;
      if (existing) {
        Object.assign(existing.metadata, consent);
        delete existing.metadata.legalHold;
        if (f.phone && !existing.phone) existing.phone = f.phone;
        existing.history.push({ at: now, agentId: "prospector", action: "inbound", detail: `pidió la auditoría${f.page ? ` en ${f.page}` : ""}` });
        if (!["replied", "meeting", "won"].includes(existing.stage) && !existing.handoff) {
          existing.stage = "verified"; // vuelve a pasar por el Archivista, que lo entrega como interesado
          existing.lockedBy = null; existing.lockUntilTick = null;
        }
        existing.updatedAt = now;
        return { leadId: existing.id, created: false, referred: !!referrer };
      }
      if (!d.sources.some((s) => s.id === source)) {
        d.sources.push({ id: source, name: referrer ? "Referidos de clientes" : "Web · auditoría gratuita", active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: d.counters.tick });
      }
      const lead: Lead = {
        id: uid("lead"), company: f.company.trim().slice(0, 160), contact: (f.contact ?? "").trim().slice(0, 120), email, phone: f.phone?.trim() || null,
        sector: (f.sector ?? "").trim().slice(0, 80) || "desconocido", city: (f.city ?? "").trim().slice(0, 80), employees: 0,
        channel: email ? "email" : "phone", stage: "sourced", score: 0, source, variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null,
        lockedBy: null, lockUntilTick: null,
        history: [{ at: now, agentId: "prospector", action: "inbound", detail: referrer ? `referido por ${referrer.company}` : `auditoría gratuita${f.page ? ` · ${f.page}` : ""}` }],
        metadata: { website: f.website?.trim() || null, ...consent }, createdAt: now, updatedAt: now,
      };
      d.leads.push(lead);
      track(d, "leads", 1, now);
      d.counters.money.inbound += 1;
      if (referrer) d.counters.money.referrals += 1;
      d.sources.find((s) => s.id === source)!.leads += 1;
      d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: now, agentId: "prospector", type: "task",
        message: referrer ? `${referrer.company} nos recomienda a ${lead.company} (formulario)` : `Nueva solicitud de auditoría: ${lead.company}${lead.city ? ` (${lead.city})` : ""}` });
      return { leadId: lead.id, created: true, referred: !!referrer };
    });
    await this.broadcast();
    return res;
  }

  /** Desenlaces reales que llegan por webhook (respuesta, rebote, queja, llamada). */
  async externalEvent(e: { type: "reply" | "bounce" | "spam" | "unsubscribe" | "call" | "meeting" | "payment" | "churn" | "signal"; signal?: SignalKind; value?: number; leadId?: string; email?: string; positive?: boolean; outcome?: string; objection?: string; showed?: boolean; amount?: number; text?: string; subject?: string }) {
    await this.store.mutate((d) => {
      const lead = d.leads.find((l) => (e.leadId && l.id === e.leadId) || (e.email && l.email?.toLowerCase() === e.email.toLowerCase()));
      if (e.type === "signal") {
        // Señales de clientes: el lead puede estar archivado, el cliente no
        const client = d.clients.find((c) => c.status === "active" && (c.leadId === (lead?.id ?? e.leadId)));
        if (!client) throw new Error("Cliente activo no encontrado para ese lead");
        if (!e.signal) throw new Error("Falta signal");
        if (e.signal === "nps" && (e.value === undefined || e.value > 10)) throw new Error("NPS entre 0 y 10");
        applySignal(client, { at: this.clock().toISOString(), kind: e.signal, value: e.value ?? null });
        return;
      }
      if (!lead) throw new Error("Lead no encontrado");
      const ctx: TickCtx = { d, tick: d.counters.tick, now: new Date().toISOString(), rng: this.rng, connectors: this.connectors, mode: this.mode, work: new Map() };
      const sup = (v: string | null) => { if (v && !d.suppression.includes(v.toLowerCase())) d.suppression.push(v.toLowerCase()); };
      const move = (stage: Lead["stage"], detail: string) => { lead.history.push({ at: ctx.now, agentId: "sequencer", action: `${lead.stage} → ${stage}`, detail }); lead.stage = stage; lead.updatedAt = ctx.now; };
      if (e.type === "reply" && lead.stage === "contacted") registerReply(ctx, lead, e.positive ?? true, [e.subject, e.text].filter(Boolean).join("\n"));
      else if (e.type === "bounce") { sup(lead.email); move("disqualified", "rebote (webhook)"); d.events.push({ id: uid("ev"), tick: ctx.tick, timestamp: ctx.now, agentId: "sequencer", type: "email_bounced", message: `Rebote: ${lead.email}`, payload: { leadId: lead.id, sourceId: lead.source } }); }
      else if (e.type === "spam") { sup(lead.email); move("unsubscribed", "queja de spam (webhook)"); d.events.push({ id: uid("ev"), tick: ctx.tick, timestamp: ctx.now, agentId: "sequencer", type: "spam_complaint", message: `Queja de spam: ${lead.company}`, payload: { leadId: lead.id } }); }
      else if (e.type === "unsubscribe") { sup(lead.email); sup(lead.phone); move("unsubscribed", "baja (webhook)"); }
      else if (e.type === "call" && lead.handoff && e.text) {
        // Transcripción de la centralita para un interesado: se analiza como una llamada registrada a mano
        const outcome: CallOutcome = e.outcome === "interested" ? "interested" : e.outcome === "objection" ? "later" : e.outcome === "no_answer" ? "no_answer" : e.outcome ? "no" : "later";
        recordCall(d, lead, { outcome, transcript: e.text, by: "centralita", now: ctx.now });
      } else if (e.type === "call") applyCallOutcome(ctx, lead, e.outcome ?? "no_answer", e.objection);
      else if (e.type === "meeting" && lead.stage === "meeting") {
        // El calendario informa si se presentó; el Cierre actúa en su siguiente ciclo
        if (e.showed === false) lead.metadata.noShowReported = true; // el Cierre lo reagenda o lo da por perdido
        else { lead.metadata.showed = true; countFunnel(d, lead, "showed"); }
      } else if (e.type === "payment" || e.type === "churn") {
        const client = d.clients.find((c) => c.leadId === lead.id && c.status === "active");
        if (!client) throw new Error("Cliente activo no encontrado para ese lead");
        if (e.type === "payment") {
          const amount = e.amount ?? client.monthly;
          d.counters.money.cash += amount;
          d.counters.money.recurringCash += amount;
        } else churnClient(d, client, client.guarantee && client.daysActive <= 30);
      }
    });
    await this.broadcast();
  }

  async reset(): Promise<void> {
    await this.store.reset();
    await this.syncLoop();
    await this.broadcast();
  }
}

/** Extrae los leads pendientes de notificar al CRM. */
function takeCrmPending(d: import("@/domain/types").OfficeData): Lead[] {
  const out: Lead[] = [];
  for (const l of d.leads) if (l.metadata.crmPending) { delete l.metadata.crmPending; out.push(structuredClone(l)); }
  return out;
}

/** Recalcula estados sin avanzar el tick (tras acciones humanas). */
function refreshStatuses(d: import("@/domain/types").OfficeData) {
  const pending = new Set(d.decisions.filter((x) => x.status === "pending").map((x) => x.agentId));
  for (const a of d.agents) {
    if (a.pausedBy) { a.status = "paused"; a.currentTask = a.pausedReason; }
    else if (pending.has(a.id)) a.status = "needs_decision";
    else if (a.status === "paused" || a.status === "needs_decision") a.status = "idle";
  }
}

// ------------------------------------------------------------ singleton por proceso

const g = globalThis as unknown as { __officeEngine?: Engine; __officeBoot?: Promise<void> };

export async function getEngine(): Promise<Engine> {
  if (!g.__officeEngine) {
    const engine = new Engine();
    g.__officeEngine = engine;
    // Si el arranque falla (p.ej. base de datos caída), se descarta para reintentar en la próxima petición.
    g.__officeBoot = engine.syncLoop().catch((e) => {
      if (g.__officeEngine === engine) { g.__officeEngine = undefined; g.__officeBoot = undefined; }
      throw e;
    });
  }
  const engine = g.__officeEngine;
  await g.__officeBoot;
  return engine;
}
