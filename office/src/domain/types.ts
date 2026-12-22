// ============================================================================
// Dominio de la Oficina Virtual Autónoma. Tipos estrictos compartidos por
// motor (servidor) e interfaz (cliente). Sin dependencias.
// ============================================================================

export type ZoneId = "command" | "leadgen" | "outreach" | "calling";

export type AgentStatus = "working" | "idle" | "paused" | "learning" | "needs_decision";

export type AgentKind =
  | "director" | "strategist" | "researcher" | "analyst"
  | "prospector" | "enricher" | "verifier" | "archivist"
  | "copywriter" | "sequencer" | "messenger" | "deliverability" | "ab_tester"
  | "caller" | "objection_handler" | "scheduler" | "closer"
  | "hook_researcher" | "intent_analyst" | "handoff";

export type Channel = "email" | "whatsapp" | "phone";

export interface IsoPosition {
  /** Coordenadas en la rejilla isométrica (unidades de baldosa). */
  x: number;
  y: number;
}

export interface Zone {
  id: ZoneId;
  name: string;
  color: string;
  /** Rectángulo de la zona en la rejilla isométrica. */
  origin: IsoPosition;
  size: { w: number; h: number };
}

export interface AgentMetrics {
  tasksTotal: number;
  errorsTotal: number;
  tokensTotal: number;
  costUsdTotal: number;
  /** Tareas por tick en los últimos N ticks (para sparkline). */
  recent: number[];
  /** Métrica principal del agente (p.ej. "leads/h", "tasa respuesta"). */
  kpiLabel: string;
  kpiValue: number;
}

export interface Agent {
  id: string;
  name: string;
  kind: AgentKind;
  role: string;
  zone: ZoneId;
  position: IsoPosition;
  avatarColor: string;
  status: AgentStatus;
  /** Texto corto de lo que está haciendo ahora mismo. */
  currentTask: string | null;
  systemPrompt: string;
  /** Reglas base propias (además de las heredadas del Shared Brain). */
  baseRules: string[];
  /** Capacidad: tareas máximas por tick. */
  capacity: number;
  pausedReason: string | null;
  pausedBy: "human" | "director" | "autonomy" | null;
  metrics: AgentMetrics;
  lastHeartbeat: string;
  /** Tick en el que aprendió algo por última vez (estado "learning"). */
  learningUntilTick: number;
}

export type BrainCategory = "rule" | "knowledge" | "learning" | "script";

export interface SharedBrainEntry {
  id: string;
  category: BrainCategory;
  title: string;
  content: string;
  /** 1 (baja) .. 5 (crítica). Las de mayor prioridad se inyectan primero. */
  priority: 1 | 2 | 3 | 4 | 5;
  /** "all" o lista de ids de agentes. */
  scope: "all" | string[];
  tags: string[];
  active: boolean;
  updatedBy: string;
  updatedAt: string;
  createdAt: string;
}

export type LeadStage =
  | "sourced" | "enriched" | "verified" | "qualified" | "contacted"
  | "replied" | "meeting" | "won" | "lost" | "disqualified" | "unsubscribed";

export interface LeadHistoryItem {
  at: string;
  agentId: string;
  action: string;
  detail?: string;
}

/** Acuerdo cerrado con un cliente (modelo de dinero). Importes en EUR sin IVA. */
export interface Deal {
  offerId: string;
  offerName: string;
  setup: number;
  monthly: number;
  /** Coste directo de entregar (para el margen bruto). */
  setupCost: number;
  monthlyCost: number;
  upsells: string[];
  wonTick: number;
  wonAt: string;
}

export interface Lead {
  id: string;
  company: string;
  contact: string;
  email: string | null;
  phone: string | null;
  sector: string;
  city: string;
  employees: number;
  channel: Channel;
  stage: LeadStage;
  score: number;
  source: string;
  /** Variante A/B asignada en outreach. */
  variantId: string | null;
  touches: number;
  lastTouchTick: number | null;
  /** Fecha real del último contacto (los plazos en modo real se miden en horas, no en ticks). */
  lastTouchAt: string | null;
  /** Lock para que dos agentes no trabajen el mismo lead a la vez. */
  lockedBy: string | null;
  lockUntilTick: number | null;
  history: LeadHistoryItem[];
  metadata: Record<string, string | number | boolean | null>;
  /** Entrega a una persona: el lead está listo para que le llames y le visites (lo gestiona el humano). */
  handoff?: Handoff;
  /** Solo en ganados: qué compró y por cuánto. */
  deal?: Deal | null;
  createdAt: string;
  updatedAt: string;
}

export type EventType =
  | "task" | "lead_moved" | "email_sent" | "email_bounced" | "spam_complaint" | "reply"
  | "call" | "meeting_booked" | "learning" | "anomaly" | "decision_created" | "decision_resolved"
  | "status_change" | "instruction" | "chat" | "error" | "cost" | "system";

export interface AgentEvent {
  id: string;
  tick: number;
  timestamp: string;
  agentId: string;
  type: EventType;
  message: string;
  payload?: Record<string, unknown>;
  costUsd?: number;
  tokens?: number;
}

export type DecisionKind = "approve" | "decide" | "pick" | "objection" | "alert";
export type Risk = "low" | "medium" | "high" | "critical";

/** Acciones que el motor sabe ejecutar al resolver una decisión. */
export type DecisionAction =
  | { type: "noop" }
  | { type: "resume_agent"; agentId: string; volumePct?: number }
  | { type: "keep_paused"; agentId: string }
  | { type: "select_variant"; experimentId: string; variantId: string }
  | { type: "extend_experiment"; experimentId: string }
  | { type: "add_brain_entry"; entry: Pick<SharedBrainEntry, "category" | "title" | "content" | "priority"> & { scope?: SharedBrainEntry["scope"] } }
  | { type: "approve_lead_offer"; leadId: string; approved: boolean }
  | { type: "set_tick_ms"; tickMs: number }
  | { type: "set_source_active"; sourceId: string; active: boolean }
  | { type: "new_experiment" }
  | { type: "set_capacity"; agentId: string; capacity: number }
  | { type: "save_client"; clientId: string }
  | { type: "select_offer_variant"; variantId: string }
  | { type: "set_engine_spend"; engine: import("@/orchestrator/attribution").AcqEngine; monthlyEur: number }
  /** Crear EN PAUSA en Meta una campaña auditada (spec sellado por hash). Lo ejecuta el motor tras la aprobación humana. */
  | { type: "meta_ads_create"; spec: Record<string, unknown>; specHash: string };

export interface DecisionOption {
  id: string;
  label: string;
  description: string;
  action: DecisionAction;
  recommended?: boolean;
}

export interface Decision {
  id: string;
  agentId: string;
  kind: DecisionKind;
  title: string;
  context: string;
  options: DecisionOption[];
  risk: Risk;
  status: "pending" | "resolved";
  createdTick: number;
  createdAt: string;
  resolution: {
    optionId: string;
    by: "human" | "autonomy";
    note: string;
    at: string;
  } | null;
}

export interface Variant {
  id: string;
  label: string;
  subject: string;
  angle: string;
  sent: number;
  replies: number;
  bounces: number;
  /** Tasa de respuesta "real" oculta, solo usada por el simulador. */
  simTrueReplyRate: number;
}

export interface Experiment {
  id: string;
  name: string;
  channel: Channel;
  status: "running" | "decided";
  variants: Variant[];
  winnerId: string | null;
  startedTick: number;
  /** Tras "ampliar muestra": no se vuelve a evaluar hasta que cada variante alcance estos envíos. */
  reviewAfterSent?: number;
}

export interface LeadSourceInfo {
  id: string;
  name: string;
  active: boolean;
  /** Calidad 0..1 (en simulación determina rebotes; en real se estima con los datos). */
  quality: number;
  leads: number;
  sent: number;
  bounces: number;
  openedTick: number;
}

export interface AutonomyPolicy {
  autopilot: boolean;
  /** Milisegundos por tick cuando el piloto automático está activo. */
  tickMs: number;
  /** Decisiones con riesgo <= este nivel se resuelven solas con la opción recomendada. */
  autoResolveMaxRisk: "none" | "low" | "medium" | "high";
  /** Ticks de gracia para que un humano decida antes de la auto-resolución. */
  autoResolveAfterTicks: number;
  autoPauseDegradedChannels: boolean;
  autoRotateWinners: boolean;
  dailySendCap: number;
  dailyBudgetUsd: number;
  thresholds: {
    bounceRatePct: number;
    spamRatePct: number;
    replyRateDropPct: number;
    minSampleForAB: number;
  };
  directorEveryTicks: number;
  /** Máximo de leads en memoria: por encima se archivan los cerrados más antiguos. */
  maxActiveLeads: number;
  /** Simulación: cuántos ticks dura un "día" (cuota y presupuesto diarios se reinician). */
  simTicksPerDay: number;
  /** Modo real: plazos en horas (en simulación se usan ticks equivalentes). */
  timing: {
    followupAfterHours: number;
    callRetryAfterHours: number;
    closeAfterMeetingHours: number;
    leadFetchEveryMinutes: number;
    directorSummaryEveryHours: number;
    /** Reactivación de la base de datos: días tras una pérdida "blanda". */
    reactivateAfterDays: number;
  };
  /** Economía: tipo de cambio y costes fijos para calcular el CAC real. */
  /** Palancas de crecimiento activables. */
  /** Modo «llamas tú»: los interesados reales se entregan a una persona con su ficha de visita. */
  handoff: { enabled: boolean };
  /** Cumplimiento: país por defecto y autorizaciones expresas del responsable para el email en frío (por país). */
  compliance: { country: string; coldEmailAck: Record<string, { by: string; at: string }> };
  /** Captación: gasto mensual declarado por motor (anuncios, datos, herramientas) para el coste por interesado. */
  acquisition: { monthlySpendEur: Partial<Record<import("@/orchestrator/attribution").AcqEngine, number>> };
  /** Red anónima entre empresas: aportar mis cifras agregadas y usar las de la red. */
  network: { share: boolean; use: boolean };
  /** Director con objetivos (fase 3): meta semanal de interesados y límites para actuar solo. */
  goals: import("@/orchestrator/goals").Goals;
  growth: {
    /** Lead magnet: la auditoría gratuita genera leads inbound (ya interesados). */
    leadMagnet: boolean;
    inboundPerDay: number;
    /** Depósito al agendar (0 = desactivado): menos reservas, muchas menos ausencias. */
    depositEur: number;
    /** Ofrecer pago anual (10 meses por 12) al cerrar. */
    annualOffer: boolean;
    /** Pedir testimonio a los clientes satisfechos y usarlo como prueba social. */
    testimonials: boolean;
    /** Test A/B de oferta (precio/garantía). */
    offerTesting: boolean;
  };
  economics: {
    usdToEur: number;
    /** Herramientas, dominio, servidor, etc. por día. */
    fixedCostPerDayEur: number;
    /** Meses que se espera que dure un cliente (para el LTGP). */
    expectedLifetimeMonths: number;
  };
}

export type FunnelStep = "qualified" | "contacted" | "replied" | "meeting" | "showed" | "won";

export interface MoneyCounters {
  clients: number;
  /** Caja cobrada: alta + primera cuota de cada cliente (y upsells). */
  cash: number;
  /** Ingreso recurrente mensual de los clientes activos. */
  mrr: number;
  /** Coste mensual de entregar a esos clientes. */
  mrrCost: number;
  /** Beneficio bruto de las altas (alta + upsells - costes de implantación). */
  setupGross: number;
  /** Beneficio bruto esperado de toda la vida de los clientes. */
  ltgp: number;
  upsells: number;
  downsells: number;
  referrals: number;
  reactivated: number;
  reminders: number;
  noShows: number;
  /** Suma de ticks / minutos entre la respuesta del lead y la primera acción (speed to lead). */
  speedSum: number;
  speedCount: number;
  /** Cobros recurrentes acumulados (cuotas mensuales tras la primera). */
  recurringCash: number;
  churned: number;
  saved: number;
  deposits: number;
  testimonials: number;
  annualPrepaid: number;
  inbound: number;
}

/** Cliente activo o dado de baja: sobrevive al archivado de leads. */
export interface ClientRecord {
  id: string;
  leadId: string;
  company: string;
  sector: string;
  source: string;
  offerId: string;
  monthly: number;
  monthlyCost: number;
  wonTick: number;
  /** 0..100: probabilidad de quedarse. Por debajo de 40 está en riesgo. */
  health: number;
  status: "active" | "churned";
  churnTick: number | null;
  /** Pagó el año por adelantado: no se le cobra cuota mensual hasta este día lógico. */
  prepaidUntilDay: number | null;
  testimonial: boolean;
  /** Compró con garantía: si se va en el primer mes se le devuelve la primera cuota. */
  guarantee: boolean;
  /** Días lógicos que lleva como cliente. */
  daysActive: number;
  /** Encaje con el cliente ideal al cerrar (score del lead): los de peor encaje se van antes. */
  fitScore: number;
  /** Fase 3 · señales reales (webhook), historial diario de salud y tareas para una persona. */
  signals?: import("@/orchestrator/retention").ClientSignal[];
  healthHistory?: number[];
  tasks?: import("@/orchestrator/retention").ClientTask[];
  nps?: number | null;
  usagePct?: number;
  upsellOfferedAt?: string | null;
  upsells?: string[];
}

/** Estadísticas por fuente o por sector (no se pierden al archivar). */
export interface SegmentStats {
  contacted: number;
  replied: number;
  meeting: number;
  won: number;
  revenue: number;
}

export interface OfferVariant {
  id: string;
  label: string;
  setup: number;
  guarantee: boolean;
  offered: number;
  won: number;
  revenue: number;
}

/** Test A/B de oferta (precio y garantía), medido por INGRESO por oferta presentada, no por tasa de cierre. */
export interface OfferTest {
  id: string;
  status: "running" | "decided";
  variants: OfferVariant[];
  winnerId: string | null;
}

export interface WeeklyReport {
  id: string;
  week: number;
  tick: number;
  at: string;
  newClients: number;
  cash: number;
  mrr: number;
  mrrDelta: number;
  churned: number;
  bottleneck: string;
  topSource: string | null;
  topSector: string | null;
  text: string;
}

/** Cambio parcial de política (los objetos anidados también admiten parciales). */
export type PolicyPatch = Partial<Omit<AutonomyPolicy, "thresholds" | "timing" | "economics" | "growth" | "handoff" | "compliance" | "acquisition" | "goals" | "network">> & {
  goals?: Partial<AutonomyPolicy["goals"]>;
  network?: Partial<AutonomyPolicy["network"]>;
  handoff?: Partial<AutonomyPolicy["handoff"]>;
  acquisition?: Partial<AutonomyPolicy["acquisition"]>;
  growth?: Partial<AutonomyPolicy["growth"]>;
  thresholds?: Partial<AutonomyPolicy["thresholds"]>;
  timing?: Partial<AutonomyPolicy["timing"]>;
  economics?: Partial<AutonomyPolicy["economics"]>;
};

export interface Counters {
  tick: number;
  /** Clave del día actual: fecha real (modo real) o "sim-N" (simulación). */
  day: string;
  /** Las métricas de salud del canal solo cuentan eventos posteriores a este tick (se reinicia al reanudar). */
  healthResetTick: number;
  /** Último tick en que se emitió cada alerta (enfriamiento para no repetirlas). */
  cooldowns: Record<string, number>;
  lastLeadFetchAt: string | null;
  lastSummaryAt: string | null;
  /** Leads cerrados que se archivaron fuera de la memoria activa, por etapa final. */
  archived: Partial<Record<LeadStage, number>>;
  /** Cuántos leads han llegado a cada hito del embudo (no se pierde al archivar). */
  funnel: Partial<Record<FunnelStep, number>>;
  /** Dinero acumulado (no se pierde al archivar). */
  money: MoneyCounters;
  bySource: Record<string, SegmentStats>;
  bySector: Record<string, SegmentStats>;
  offerTest: OfferTest | null;
  /** Foto de los contadores al empezar la semana (para el informe semanal). */
  weekStart: { week: number; days: number; clients: number; cash: number; mrr: number; churned: number };
  /** Uso del mes en curso y de los 12 anteriores (límites del plan y facturación). */
  usage?: import("@/orchestrator/usage").MonthlyUsage;
  usageHistory?: import("@/orchestrator/usage").MonthlyUsage[];
  sentToday: number;
  costTodayUsd: number;
  tokensToday: number;
  costTotalUsd: number;
  /** Interesados reales acumulados (respuesta con interés, formulario, llamada o entrega). */
  interested?: number;
}

// ------------------------------------------------------------------ Jarvis

export interface JarvisAction {
  tool: string;
  summary: string;
}

export interface JarvisProposal {
  id: string;
  title: string;
  detail: string;
  risk: Risk;
  tool: string;
  input: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "failed";
  createdAt: string;
  result?: string;
}

export interface JarvisMessage {
  id: string;
  role: "user" | "jarvis";
  text: string;
  at: string;
  actions?: JarvisAction[];
  proposalIds?: string[];
}

export interface JarvisState {
  messages: JarvisMessage[];
  proposals: JarvisProposal[];
}

/** Estado completo persistido. */
/** Categoría de una respuesta según el Analista de interés. */
export type IntentCategory = "listo" | "pregunta" | "mas_adelante" | "no_interesado" | "baja" | "fuera_oficina";

export interface VisitBrief {
  /** Resumen en 2-3 frases: quién es, qué ha dicho y qué quiere. */
  summary: string;
  whyNow: string;
  hook: string;
  /** Qué ofrecerle en concreto (oficina virtual adaptada a su caso). */
  proposal: string;
  callScript: string[];
  likelyObjections: { q: string; a: string }[];
  bestTime: string | null;
}

export type HandoffStatus = "ready" | "called" | "visit" | "won" | "later" | "lost";

export interface Handoff {
  status: HandoffStatus;
  readyAt: string;
  updatedAt: string;
  intent: { category: IntentCategory; reason: string; signals: string[] };
  replyText: string | null;
  brief: VisitBrief;
  visitAt: string | null;
  notifiedAt: string | null;
  notes: { at: string; by: string; text: string }[];
}

export interface OfficeData {
  version: 1;
  agents: Agent[];
  brain: SharedBrainEntry[];
  leads: Lead[];
  events: AgentEvent[];
  decisions: Decision[];
  experiments: Experiment[];
  sources: LeadSourceInfo[];
  policy: AutonomyPolicy;
  counters: Counters;
  /** Emails/dominios dados de baja o con queja: no se vuelve a contactar. */
  suppression: string[];
  /** Conversación con Jarvis y acciones propuestas pendientes de confirmar. */
  jarvis: JarvisState;
  clients: ClientRecord[];
  reports: WeeklyReport[];
  /** Campaña comercial activa (sectores, ganchos, secuencia y criterios de entrega). */
  campaign?: import("@/campaigns/asturias").Campaign | null;
  /** Puntuación que aprende de los resultados reales (regresión logística en línea). */
  learning?: import("@/lib/learner").LearningModel;
  /** Lo que funciona en otras empresas (agregado anónimo que reparte la plataforma). */
  network?: import("@/orchestrator/network").NetworkInsights;
  /** Llamadas registradas y analizadas (fase 3). */
  calls?: import("@/orchestrator/calls").CallLog[];
  /** Diario y contadores del director con objetivos. */
  director?: import("@/orchestrator/goals").DirectorState;
}

export interface GlobalMetrics {
  tick: number;
  leadsTotal: number;
  byStage: Record<LeadStage, number>;
  sentToday: number;
  replyRatePct: number;
  bounceRatePct: number;
  spamRatePct: number;
  meetings: number;
  costTodayUsd: number;
  tokensToday: number;
  pendingDecisions: number;
  agentsByStatus: Record<AgentStatus, number>;
}

/** Instantánea que se envía a la interfaz. */
export interface OfficeSnapshot {
  mode: "simulation" | "live";
  zones: Zone[];
  agents: Agent[];
  decisions: Decision[];
  experiments: Experiment[];
  sources: LeadSourceInfo[];
  policy: AutonomyPolicy;
  metrics: GlobalMetrics;
  vault: { total: number; qualified: number; inPipeline: number; suppressed: number; archived: number };
  recentEvents: AgentEvent[];
  connectors: ConnectorStatus[];
  jarvis: { mode: "mock" | "live"; messages: JarvisMessage[]; proposals: JarvisProposal[] };
  economics: import("@/orchestrator/economics").Economics;
  /** Bandeja de interesados entregados a una persona (con su ficha de visita). */
  handoff: HandoffItem[];
  campaign: { id: string; name: string; region: string; sectors: number; municipalities: number; signatureSet: boolean } | null;
  /** Red anónima: lo que funciona en otras empresas de tus sectores. */
  network: import("@/orchestrator/network").NetworkInsights | null;
  /** Riesgo de baja con motivos y tareas de retención / ampliación. */
  retention: import("@/orchestrator/retention").RetentionView;
  /** Qué técnicas preceden a un «sí» por sector (análisis de llamadas). */
  callInsights: import("@/orchestrator/calls").SectorInsight[];
  /** Director con objetivos: ritmo, coste, días sin intervenir y su diario. */
  goals: import("@/orchestrator/goals").GoalStatus;
}

export interface HandoffItem extends Handoff {
  leadId: string;
  company: string;
  sector: string;
  city: string;
  contact: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  /** Llamadas registradas a este interesado (la última primero). */
  calls: { at: string; outcome: import("@/orchestrator/calls").CallOutcome; techniques: string[]; objections: string[]; nextStep: string | null }[];
  /** Clientes ganados: código para su enlace de recomendación. */
  referralCode: string | null;
  /** Vino por el formulario o por un referido (consentimiento registrado). */
  origin: "contenido" | "referido" | "frio" | "anuncios";
}

export interface ConnectorStatus {
  id: string;
  label: string;
  /** mock = simulado (solo espacios de demostración) · live = conectado · off = sin conectar (espacio real). */
  mode: "mock" | "live" | "off";
  detail: string;
}

export const LEAD_STAGES: LeadStage[] = [
  "sourced", "enriched", "verified", "qualified", "contacted",
  "replied", "meeting", "won", "lost", "disqualified", "unsubscribed",
];

export const AGENT_STATUSES: AgentStatus[] = ["working", "idle", "paused", "learning", "needs_decision"];

export const RISK_ORDER: Record<Risk | "none", number> = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
