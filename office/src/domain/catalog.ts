import type { Agent, AgentKind, AutonomyPolicy, IsoPosition, SharedBrainEntry, Zone, ZoneId } from "./types";

// ---------------------------------------------------------------------------
// Zonas (rejilla isométrica). Cuatro departamentos alrededor del núcleo central
// (Shared Brain + Director) en el punto CORE.
// ---------------------------------------------------------------------------

export const ZONES: Zone[] = [
  { id: "command", name: "Command", color: "#8b5cf6", origin: { x: 0, y: 0 }, size: { w: 8, h: 6 } },
  { id: "leadgen", name: "Lead Generation", color: "#0ea5e9", origin: { x: 10, y: 0 }, size: { w: 8, h: 6 } },
  { id: "outreach", name: "Outreach", color: "#f59e0b", origin: { x: 0, y: 8 }, size: { w: 8, h: 6 } },
  { id: "calling", name: "Calling", color: "#ef4444", origin: { x: 10, y: 8 }, size: { w: 8, h: 6 } },
];

export const CORE: IsoPosition = { x: 9, y: 7 };
/** Posición de la estructura del Lead Vault dentro de Lead Generation. */
export const VAULT_POSITION: IsoPosition = { x: 17.7, y: 0.3 };

/** Puestos en filas horizontales (en pantalla) dentro de una zona. */
function slot(zone: ZoneId, index: number, total: number): IsoPosition {
  const z = ZONES.find((zz) => zz.id === zone)!;
  const cx = z.origin.x + z.size.w / 2 - 0.6;
  const cy = z.origin.y + z.size.h / 2 - 0.4;
  const rows = total <= 3 ? [total] : [Math.ceil(total / 2), Math.floor(total / 2)];
  let i = index;
  for (let r = 0; r < rows.length; r++) {
    const count = rows[r]!;
    if (i < count) {
      const off = rows.length === 1 ? 0 : r === 0 ? -1.35 : 1.35;
      const k = i - (count - 1) / 2;
      return { x: round(cx + off + k * 1.7), y: round(cy + off - k * 1.7) };
    }
    i -= count;
  }
  return { x: cx, y: cy };
}
const round = (n: number) => Math.round(n * 100) / 100;

interface AgentSpec {
  id: string;
  name: string;
  kind: AgentKind;
  zone: ZoneId;
  role: string;
  color: string;
  capacity: number;
  kpiLabel: string;
  systemPrompt: string;
  baseRules: string[];
}

const SPECS: AgentSpec[] = [
  // ------------------------------- COMMAND -------------------------------
  {
    id: "director", name: "Jarvis", kind: "director", zone: "command", color: "#a78bfa", capacity: 1,
    role: "Cerebro orquestador: dirige al equipo, audita métricas, detecta anomalías y habla contigo",
    kpiLabel: "anomalías detectadas",
    systemPrompt: "Eres Jarvis, el cerebro orquestador de una oficina de agentes comerciales. Supervisas métricas (respuesta, rebote, spam, reuniones, coste), detectas anomalías, propones ajustes medibles y escalas a humano solo lo crítico.",
    baseRules: ["Nunca subir volúmenes si el rebote supera el umbral", "Todo cambio estratégico queda registrado como aprendizaje", "Lo crítico siempre requiere humano"],
  },
  {
    id: "strategist", name: "Estratega", kind: "strategist", zone: "command", color: "#c4b5fd", capacity: 1,
    role: "Define ICP, segmentos y prioridades de campaña a partir de resultados",
    kpiLabel: "segmentos priorizados",
    systemPrompt: "Eres el estratega comercial. Ajustas el cliente ideal y la prioridad por sector según tasas de respuesta y reuniones reales.",
    baseRules: ["Priorizar segmentos con más reuniones por cada 100 contactos", "No abandonar un segmento con menos de 30 contactos"],
  },
  {
    id: "researcher", name: "Investigador", kind: "researcher", zone: "command", color: "#ddd6fe", capacity: 2,
    role: "Investiga mercados y fuentes (scraper / APIs) y abre nuevas listas",
    kpiLabel: "fuentes activas",
    systemPrompt: "Eres el investigador. Encuentras fuentes legítimas de empresas objetivo (APIs, directorios, registros públicos) y documentas su origen.",
    baseRules: ["Solo fuentes legítimas y con origen registrado", "Respetar robots.txt y límites de ritmo"],
  },
  {
    id: "analyst", name: "Analista", kind: "analyst", zone: "command", color: "#ede9fe", capacity: 1,
    role: "Calcula KPIs, costes por lead y por reunión",
    kpiLabel: "€ coste/reunión",
    systemPrompt: "Eres el analista. Calculas embudo, costes por etapa y alertas de presupuesto.",
    baseRules: ["Reportar coste por reunión cada ciclo de dirección"],
  },
  // ---------------------------- LEAD GENERATION ----------------------------
  {
    id: "prospector", name: "Prospector", kind: "prospector", zone: "leadgen", color: "#38bdf8", capacity: 3,
    role: "Capta empresas del ICP desde las fuentes activas",
    kpiLabel: "leads captados",
    systemPrompt: "Eres el prospector. Conviertes resultados de fuentes en fichas de empresa del ICP.",
    baseRules: ["Solo B2B", "Guardar siempre la fuente del dato (RGPD)"],
  },
  {
    id: "enricher", name: "Enriquecedor", kind: "enricher", zone: "leadgen", color: "#7dd3fc", capacity: 3,
    role: "Completa contacto, tamaño, web y teléfono",
    kpiLabel: "leads enriquecidos",
    systemPrompt: "Eres el enriquecedor. Completas datos públicos profesionales sin inventar.",
    baseRules: ["No inventar datos: si no se encuentra, se deja vacío"],
  },
  {
    id: "verifier", name: "Verificador", kind: "verifier", zone: "leadgen", color: "#bae6fd", capacity: 4,
    role: "Valida emails y teléfonos, elimina duplicados y bajas",
    kpiLabel: "% válidos",
    systemPrompt: "Eres el verificador. Validas sintaxis, dominio y estado de baja antes de cualquier contacto.",
    baseRules: ["Descartar emails personales en frío", "Nunca contactar a quien se dio de baja"],
  },
  {
    id: "archivist", name: "Archivista", kind: "archivist", zone: "leadgen", color: "#e0f2fe", capacity: 4,
    role: "Custodia el Lead Vault: puntúa, deduplica y prioriza",
    kpiLabel: "leads cualificados",
    systemPrompt: "Eres el archivista del Lead Vault. Puntúas el encaje con el ICP y priorizas la cola de outreach.",
    baseRules: ["Score < 50 se descalifica", "Mantener historial completo de cada lead"],
  },
  // ------------------------------- OUTREACH -------------------------------
  {
    id: "copywriter", name: "Copywriter", kind: "copywriter", zone: "outreach", color: "#fbbf24", capacity: 3,
    role: "Redacta mensajes personalizados por variante A/B",
    kpiLabel: "mensajes redactados",
    systemPrompt: "Eres el copywriter. Escribes mensajes B2B breves, en usted, personalizados y sin promesas falsas.",
    baseRules: ["Máximo 110 palabras", "Una sola llamada a la acción", "Sin precios en frío"],
  },
  {
    id: "sequencer", name: "Secuencias Email", kind: "sequencer", zone: "outreach", color: "#fcd34d", capacity: 4,
    role: "Envía primeros contactos y seguimientos respetando cuotas",
    kpiLabel: "emails enviados",
    systemPrompt: "Eres el gestor de secuencias. Envías respetando cuota diaria, espaciado y bajas.",
    baseRules: ["Respetar cuota diaria", "Máximo 3 toques por lead", "Enlace de baja en cada email"],
  },
  {
    id: "messenger", name: "WhatsApp", kind: "messenger", zone: "outreach", color: "#86efac", capacity: 2,
    role: "Mensajería a leads que dieron su consentimiento o respondieron",
    kpiLabel: "mensajes",
    systemPrompt: "Eres el agente de mensajería. Solo escribes a leads con conversación abierta o consentimiento.",
    baseRules: ["Nunca WhatsApp en frío", "Solo plantillas aprobadas"],
  },
  {
    id: "deliverability", name: "Entregabilidad", kind: "deliverability", zone: "outreach", color: "#fde68a", capacity: 1,
    role: "Vigila rebotes y spam; pausa canales degradados",
    kpiLabel: "% rebote",
    systemPrompt: "Eres el guardián de la entregabilidad. Si el rebote o el spam superan umbrales, frenas el canal.",
    baseRules: ["Pausar email si rebote > umbral", "Pausar email si quejas de spam > umbral"],
  },
  {
    id: "ab_tester", name: "Tests A/B", kind: "ab_tester", zone: "outreach", color: "#fef3c7", capacity: 1,
    role: "Gestiona experimentos y propone variantes ganadoras",
    kpiLabel: "experimentos",
    systemPrompt: "Eres el responsable de tests A/B. Comparas variantes con muestra suficiente antes de declarar ganador.",
    baseRules: ["No declarar ganador sin muestra mínima", "Cambiar una sola variable por test"],
  },
  // -------------------------------- CALLING --------------------------------
  {
    id: "caller", name: "Agente de voz", kind: "caller", zone: "calling", color: "#f87171", capacity: 2,
    role: "Llama a leads que respondieron o con alto score",
    kpiLabel: "llamadas",
    systemPrompt: "Eres el agente de voz. Te presentas como asistente de IA, eres breve y buscas agendar.",
    baseRules: ["Identificarse como asistente virtual", "Horario laboral (9-19h)", "Respetar si piden no ser llamados"],
  },
  {
    id: "objection_handler", name: "Objeciones", kind: "objection_handler", zone: "calling", color: "#fca5a5", capacity: 2,
    role: "Resuelve objeciones con scripts del Shared Brain",
    kpiLabel: "objeciones resueltas",
    systemPrompt: "Eres especialista en objeciones. Usas los scripts del Shared Brain y escalas las objeciones nuevas.",
    baseRules: ["Objeción no catalogada → decisión", "No presionar tras un segundo no"],
  },
  {
    id: "scheduler", name: "Agenda", kind: "scheduler", zone: "calling", color: "#fecaca", capacity: 3,
    role: "Agenda reuniones en el calendario y envía confirmaciones",
    kpiLabel: "reuniones",
    systemPrompt: "Eres el agente de agenda. Propones huecos reales y confirmas por escrito.",
    baseRules: ["Solo huecos disponibles en calendario", "Confirmación por email inmediata"],
  },
  {
    id: "closer", name: "Cierre", kind: "closer", zone: "calling", color: "#fee2e2", capacity: 2,
    role: "Seguimiento post-reunión hasta ganado/perdido",
    kpiLabel: "% cierre",
    systemPrompt: "Eres el agente de cierre. Haces seguimiento tras la reunión y preparas la propuesta.",
    baseRules: ["Descuentos solo con aprobación humana"],
  },
  // ------------------------------- CAMPAÑA Y ENTREGA A HUMANO -------------------------------
  {
    id: "hooks", name: "Ganchos", kind: "hook_researcher", zone: "outreach", color: "#fb923c", capacity: 4,
    role: "Investiga cada empresa y escribe el gancho personal del primer email (su dolor concreto, en su ciudad y sector)",
    kpiLabel: "ganchos escritos",
    systemPrompt: "Eres el investigador de ganchos. Para cada empresa escribes UNA frase de apertura concreta y verosímil sobre un problema real de su negocio (sector, ciudad, temporada), sin halagos vacíos, sin inventar datos y sin mencionar que es un email automático.",
    baseRules: ["Nunca inventar datos de la empresa (clientes, cifras, reseñas)", "Máximo 2 frases, tono cercano y profesional", "Usar el dolor del sector del playbook de la campaña"],
  },
  {
    id: "intent", name: "Analista de interés", kind: "intent_analyst", zone: "calling", color: "#fb7185", capacity: 6,
    role: "Lee cada respuesta y decide: listo para visita, pregunta, más adelante, no interesado o baja",
    kpiLabel: "respuestas analizadas",
    systemPrompt: "Eres el analista de interés. Lees la respuesta de una empresa a una campaña y la clasificas con rigor. Solo es «listo» quien muestra intención real de hablar o de recibir una visita (pide visita, llamada, demostración o precio para valorar, o da teléfono u horario). Ante la duda, no es «listo».",
    baseRules: ["Ante la duda, no es «listo»", "Quien pide la baja se da de baja siempre", "Un «más adelante» se recontacta en meses, no en días"],
  },
  {
    id: "handoff", name: "Entrega", kind: "handoff", zone: "calling", color: "#fbbf24", capacity: 3,
    role: "Prepara la ficha de visita de cada interesado listo y te lo pasa para que le llames",
    kpiLabel: "interesados entregados",
    systemPrompt: "Eres el agente de entrega. Cuando una empresa está lista, preparas una ficha de visita breve y útil para un comercial: quién es, qué ha dicho, por qué ahora, qué proponerle, guion de llamada y objeciones probables con respuesta.",
    baseRules: ["Ficha breve: se lee en 1 minuto antes de llamar", "Nada de datos inventados: solo lo que dijo y lo que sabemos", "El lead deja de recibir automatismos: ahora es de una persona"],
  },
];

const ZONE_COUNTS = SPECS.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.zone]: (acc[s.zone] ?? 0) + 1 }), {});

export function buildAgents(now: string): Agent[] {
  const seen: Record<string, number> = {};
  return SPECS.map((s) => {
    const idx = seen[s.zone] ?? 0;
    seen[s.zone] = idx + 1;
    return {
      id: s.id, name: s.name, kind: s.kind, role: s.role, zone: s.zone,
      position: slot(s.zone, idx, ZONE_COUNTS[s.zone] ?? 1),
      avatarColor: s.color, status: "idle", currentTask: null,
      systemPrompt: s.systemPrompt, baseRules: s.baseRules, capacity: s.capacity,
      pausedReason: null, pausedBy: null,
      metrics: { tasksTotal: 0, errorsTotal: 0, tokensTotal: 0, costUsdTotal: 0, recent: [], kpiLabel: s.kpiLabel, kpiValue: 0 },
      lastHeartbeat: now, learningUntilTick: -1,
    };
  });
}

export const AGENT_IDS = SPECS.map((s) => s.id);

export function defaultPolicy(): AutonomyPolicy {
  return {
    autopilot: false,
    tickMs: 1500,
    autoResolveMaxRisk: "low",
    autoResolveAfterTicks: 8,
    autoPauseDegradedChannels: true,
    autoRotateWinners: false,
    dailySendCap: 300,
    dailyBudgetUsd: 20,
    thresholds: { bounceRatePct: 4, spamRatePct: 0.5, replyRateDropPct: 40, minSampleForAB: 60 },
    directorEveryTicks: 5,
    maxActiveLeads: 2500,
    simTicksPerDay: 240,
    timing: { followupAfterHours: 72, callRetryAfterHours: 24, closeAfterMeetingHours: 24, leadFetchEveryMinutes: 60, directorSummaryEveryHours: 6, reactivateAfterDays: 60 },
    // fixedCostPerDayEur: herramientas, dominios, servidor y la parte de tu tiempo de supervisión
    economics: { usdToEur: 0.92, fixedCostPerDayEur: 120, expectedLifetimeMonths: 14 },
    handoff: { enabled: false },
    compliance: { country: "ES", coldEmailAck: {} },
    acquisition: { monthlySpendEur: {} },
    network: { share: true, use: true },
    goals: { enabled: false, interestedPerWeek: 10, maxCostPerInterestedEur: 60, minDailySendCap: 20, maxDailySendCap: 150 },
    growth: { leadMagnet: true, inboundPerDay: 6, depositEur: 0, annualOffer: true, testimonials: true, offerTesting: true },
  };
}

export function seedBrain(now: string): SharedBrainEntry[] {
  const e = (id: string, category: SharedBrainEntry["category"], title: string, content: string,
    priority: SharedBrainEntry["priority"], tags: string[] = [], scope: SharedBrainEntry["scope"] = "all"): SharedBrainEntry => ({
    id, category, title, content, priority, scope, tags, active: true, updatedBy: "sistema", updatedAt: now, createdAt: now,
  });
  return [
    e("b-icp", "knowledge", "Cliente ideal (ICP)", "Pymes españolas de 5-50 empleados: clínicas, despachos, gestorías, inmobiliarias y academias con mucho volumen de llamadas o tareas repetitivas.", 5, ["icp"]),
    e("b-offer", "knowledge", "Oferta", "Recepcionista IA por voz 24/7, automatizaciones de procesos, webs/CRM y oficinas virtuales.", 4, ["oferta"]),
    e("b-tone", "rule", "Tono y legalidad", "Español de España, trato de usted. Nunca precios en frío, resultados garantizados ni urgencia falsa. Enlace de baja en cada email.", 5, ["legal"]),
    e("b-optout", "rule", "Bajas", "Quien pida baja o se queje entra en la lista de supresión y no se vuelve a contactar por ningún canal.", 5, ["legal"]),
    e("b-cta", "script", "CTA estándar", "¿Le encaja una llamada de 15 minutos esta semana?", 3, ["cta"]),
    e("b-obj-price", "script", "Objeción: «Es caro»", "Reencuadrar en coste de llamadas perdidas al mes y proponer empezar por el módulo más pequeño.", 3, ["objecion", "precio"], ["objection_handler", "caller", "closer"]),
    e("b-obj-provider", "script", "Objeción: «Ya tenemos proveedor»", "No criticar al proveedor; ofrecer una auditoría breve gratuita de lo que aún se hace a mano.", 3, ["objecion", "proveedor"], ["objection_handler", "caller", "closer"]),
    e("b-obj-time", "script", "Objeción: «No tengo tiempo»", "Ofrecer resumen de 3 líneas por email y una llamada en la fecha que elija.", 3, ["objecion", "tiempo"], ["objection_handler", "caller", "closer"]),
    e("b-call-hours", "rule", "Horario de llamadas", "Solo de 9:00 a 19:00 en días laborables, hora peninsular.", 4, ["voz"], ["caller", "scheduler"]),
  ];
}
