// Herramientas de Jarvis: un único catálogo que usan Claude (modo real) y el intérprete local (simulación).
// Tres niveles: "read" (consultas), "act" (acciones de bajo riesgo, se ejecutan) y "confirm"
// (acciones arriesgadas: NO se ejecutan, se proponen al humano con Confirmar/Cancelar).
import { z } from "zod";

import { CATEGORY_LABEL } from "@/brain/shared-brain";
import { LEAD_STAGES, RISK_ORDER, type Agent, type JarvisProposal, type OfficeData, type Risk } from "@/domain/types";
import { uid } from "@/lib/sim";
import type { Engine } from "@/orchestrator/engine";
import { economics, findBottleneck } from "@/orchestrator/economics";
import { globalMetrics } from "@/orchestrator/snapshot";

export type ToolLevel = "read" | "act" | "confirm";

export interface ToolContext {
  engine: Engine;
  /** Acciones ejecutadas en esta respuesta (para mostrarlas como chips en la interfaz). */
  actions: { tool: string; summary: string }[];
  /** Propuestas creadas en esta respuesta. */
  proposals: JarvisProposal[];
}

export interface JarvisTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  level: ToolLevel;
  schema: S;
  run(input: z.infer<S>, ctx: ToolContext): Promise<unknown>;
}

const tool = <S extends z.ZodType>(t: JarvisTool<S>) => t;
const read = <T>(ctx: ToolContext, fn: (d: Readonly<OfficeData>) => T) => ctx.engine.store.read((d) => structuredClone(fn(d)));

// ------------------------------------------------------------------ resolución de agentes por nombre

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const ALIASES: Record<string, string> = {
  email: "sequencer", emails: "sequencer", correo: "sequencer", correos: "sequencer", secuencias: "sequencer", envios: "sequencer",
  voz: "caller", llamadas: "caller", telefono: "caller", calls: "caller",
  calendario: "scheduler", citas: "scheduler", reuniones: "scheduler",
  whatsapp: "messenger", mensajeria: "messenger",
  ab: "ab_tester", "a/b": "ab_tester", tests: "ab_tester", experimentos: "ab_tester",
  director: "director", jarvis: "director", cierre: "closer", ventas: "closer",
  captacion: "prospector", scraper: "researcher", investigacion: "researcher",
  vault: "archivist", "lead vault": "archivist", objecion: "objection_handler",
};

export function findAgent(agents: readonly Agent[], q: string): Agent | undefined {
  const n = norm(q).replace(/^(al?|el|la|los|las)\s+/, "").replace(/^agente (de )?/, "");
  return agents.find((a) => a.id === n)
    ?? agents.find((a) => norm(a.name) === n)
    ?? (ALIASES[n] ? agents.find((a) => a.id === ALIASES[n]) : undefined)
    ?? agents.find((a) => norm(a.name).includes(n) || n.includes(norm(a.name)))
    ?? Object.entries(ALIASES).filter(([k]) => n.includes(k)).map(([, id]) => agents.find((a) => a.id === id)).find(Boolean);
}

function propose(ctx: ToolContext, p: Omit<JarvisProposal, "id" | "status" | "createdAt">): JarvisProposal {
  const proposal: JarvisProposal = { ...p, id: uid("prop"), status: "pending", createdAt: new Date().toISOString() };
  ctx.proposals.push(proposal);
  return proposal;
}

const AgentArg = z.string().describe("Id o nombre del agente (p. ej. 'sequencer', 'email', 'Agente de voz', 'Jarvis')");

// ------------------------------------------------------------------ consultas

export const TOOLS: JarvisTool[] = [
  tool({
    name: "resumen_oficina", level: "read",
    description: "Estado general: KPIs del día, embudo, agentes por estado, pausas, decisiones pendientes por riesgo, experimento en curso, gasto y avisos recientes. Úsala para '¿cómo vamos?'.",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => {
      const m = globalMetrics(d);
      const pending = d.decisions.filter((x) => x.status === "pending");
      const exp = d.experiments.find((e) => e.status === "running");
      return {
        tick: m.tick, modo: ctx.engine.mode, autopilot: d.policy.autopilot,
        kpis: { leads: m.leadsTotal, enviadosHoy: m.sentToday, cuotaDiaria: d.policy.dailySendCap, respuestaPct: m.replyRatePct,
          rebotePct: m.bounceRatePct, spamPct: m.spamRatePct, reuniones: m.meetings, ganados: m.byStage.won,
          costeHoyUsd: Math.round(m.costTodayUsd * 100) / 100, presupuestoDiarioUsd: d.policy.dailyBudgetUsd },
        embudo: m.byStage,
        agentes: m.agentsByStatus,
        pausados: d.agents.filter((a) => a.pausedBy).map((a) => ({ agente: a.name, motivo: a.pausedReason, por: a.pausedBy })),
        decisionesPendientes: { total: pending.length, porRiesgo: Object.fromEntries((["low", "medium", "high", "critical"] as Risk[]).map((r) => [r, pending.filter((x) => x.risk === r).length])) },
        experimento: exp ? { nombre: exp.name, variantes: exp.variants.map((v) => ({ v: v.label, enviados: v.sent, respuestas: v.replies })) } : null,
        avisosRecientes: d.events.filter((e) => e.type === "anomaly").slice(-3).map((e) => e.message),
      };
    }),
  }),

  tool({
    name: "listar_decisiones", level: "read",
    description: "Decisiones pendientes con id, título, riesgo, contexto y opciones (★ = recomendada).",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => d.decisions.filter((x) => x.status === "pending")
      .sort((a, b) => RISK_ORDER[b.risk] - RISK_ORDER[a.risk])
      .map((x) => ({ id: x.id, titulo: x.title, riesgo: x.risk, agente: d.agents.find((a) => a.id === x.agentId)?.name, contexto: x.context.slice(0, 300),
        opciones: x.options.map((o) => ({ id: o.id, etiqueta: o.label + (o.recommended ? " ★" : "") })) }))),
  }),

  tool({
    name: "ver_agente", level: "read",
    description: "Detalle de un agente: estado, tarea, KPI, métricas y actividad reciente.",
    schema: z.object({ agente: AgentArg }),
    run: async ({ agente }, ctx) => read(ctx, (d) => {
      const a = findAgent(d.agents, agente);
      if (!a) return { error: `No encuentro al agente "${agente}". Agentes: ${d.agents.map((x) => x.name).join(", ")}` };
      return {
        id: a.id, nombre: a.name, rol: a.role, zona: a.zone, estado: a.status, tarea: a.currentTask, pausa: a.pausedReason,
        kpi: `${a.metrics.kpiLabel}: ${a.metrics.kpiValue}`, tareas: a.metrics.tasksTotal, errores: a.metrics.errorsTotal,
        costeUsd: Math.round(a.metrics.costUsdTotal * 1000) / 1000,
        actividad: d.events.filter((e) => e.agentId === a.id).slice(-8).map((e) => `#${e.tick} ${e.message}`),
      };
    }),
  }),

  tool({
    name: "buscar_leads", level: "read",
    description: "Busca leads en el Lead Vault por texto (empresa, sector, ciudad) y/o etapa.",
    schema: z.object({
      texto: z.string().optional(),
      etapa: z.enum(LEAD_STAGES as [string, ...string[]]).optional(),
      limite: z.number().int().min(1).max(20).optional(),
    }),
    run: async ({ texto, etapa, limite }, ctx) => read(ctx, (d) => {
      // Cada palabra debe aparecer en algún campo; se toleran plurales ("clínicas" ~ "clínica")
      const STOP = new Set(["de", "en", "la", "el", "los", "las", "del", "y", "con"]);
      const tokens = norm(texto ?? "").split(/\s+/).filter((w) => w && !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(es|s)$/, "") : w));
      const rows = d.leads.filter((l) => {
        if (etapa && l.stage !== etapa) return false;
        const hay = norm(`${l.company} ${l.sector} ${l.city} ${l.contact}`);
        return tokens.every((w) => hay.includes(w));
      });
      return { total: rows.length, leads: rows.slice(0, limite ?? 8).map((l) => ({ empresa: l.company, sector: l.sector, ciudad: l.city, etapa: l.stage, score: l.score, toques: l.touches })) };
    }),
  }),

  tool({
    name: "ver_experimentos", level: "read",
    description: "Experimentos A/B recientes con envíos, respuestas y ganadora.",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => d.experiments.slice(-4).map((e) => ({
      nombre: e.name, estado: e.status, ganadora: e.variants.find((v) => v.id === e.winnerId)?.label ?? null,
      variantes: e.variants.map((v) => ({ v: v.label, asunto: v.subject, enviados: v.sent, respuestas: v.replies, tasaPct: v.sent ? Math.round((v.replies / v.sent) * 1000) / 10 : 0 })),
    }))),
  }),

  tool({
    name: "ver_shared_brain", level: "read",
    description: "Entradas activas del Shared Brain (reglas, conocimiento, scripts, aprendizajes).",
    schema: z.object({ categoria: z.enum(["rule", "knowledge", "learning", "script"]).optional() }),
    run: async ({ categoria }, ctx) => read(ctx, (d) => d.brain.filter((b) => b.active && (!categoria || b.category === categoria))
      .map((b) => ({ tipo: CATEGORY_LABEL[b.category], titulo: b.title, contenido: b.content.slice(0, 200), prioridad: b.priority }))),
  }),

  tool({
    name: "economia_negocio", level: "read",
    description: "Las cuentas del negocio: clientes, caja cobrada, MRR, beneficio bruto por cliente (LTGP), coste de adquisición (CAC), ratio LTGP:CAC, meses de retorno, y las palancas del modelo de dinero (upsells, downsells, referidos, reactivaciones, asistencia, velocidad de respuesta).",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => {
      const e = economics(d, ctx.engine.mode);
      return { ...e.unit, embudo: e.funnel.counts, tasas: { respuesta: e.funnel.reply, agendado: e.funnel.book, asistencia: e.funnel.show, cierre: e.funnel.close },
        palancas: { upsells: e.money.upsells, downsells: e.money.downsells, referidos: e.money.referrals, reactivados: e.money.reactivated,
          recordatorios: e.money.reminders, ausencias: e.money.noShows, asistenciaPct: e.showRatePct, velocidadRespuesta: e.speedToLead },
        nota: ctx.engine.mode === "simulation" ? "En simulación el CAC solo incluye costes del sistema y los fijos configurados." : undefined };
    }),
  }),

  tool({
    name: "rendimiento_por_segmento", level: "read",
    description: "Rendimiento por fuente de leads y por sector: contactados, respuestas, clientes, ingresos e ingreso por contacto. Úsala para decidir dónde poner más volumen.",
    schema: z.object({ por: z.enum(["fuente", "sector"]).optional() }),
    run: async ({ por }, ctx) => read(ctx, (d) => {
      const e = economics(d, ctx.engine.mode);
      const rows = (por === "sector" ? e.segments.bySector : e.segments.bySource).slice(0, 8);
      return rows.map((r) => ({ segmento: r.key, contactados: r.contacted, respuestas: r.replied, clientes: r.won, ingresos: Math.round(r.revenue), ingresoPorContacto: r.revenuePerContact }));
    }),
  }),

  tool({
    name: "clientes", level: "read",
    description: "Cartera de clientes: activos, bajas, en riesgo (salud < 40), salud media, pagos anuales, testimonios, test de oferta e informe semanal más reciente.",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => {
      const e = economics(d, ctx.engine.mode);
      return { ...e.clients, enRiesgo: e.clients.atRiskList.map((c) => ({ empresa: c.company, salud: c.health })),
        testOferta: e.offerTest ? { estado: e.offerTest.status, ganadora: e.offerTest.winnerId, variantes: e.offerTest.variants.map((v) => ({ v: v.label, ofertas: v.offered, cierres: v.won, ingresoPorOferta: v.offered ? Math.round(v.revenue / v.offered) : 0 })) } : null,
        ultimoInforme: d.reports.at(-1)?.text ?? null };
    }),
  }),

  tool({
    name: "interesados_listos", level: "read",
    description: "Interesados reales listos para que el humano les llame y les visite (campaña en modo «llamas tú»), con su ficha: qué dijeron, " +
      "por qué ahora, qué proponer, mejor hora y teléfono. Úsala cuando pregunten a quién llamar, qué interesados hay o cómo va la campaña.",
    schema: z.object({ estado: z.enum(["pendientes", "todos"]).optional() }),
    run: async ({ estado }, ctx) => read(ctx, (d) => {
      const list = d.leads.filter((l) => l.handoff && (estado === "todos" || l.handoff.status === "ready" || l.handoff.status === "called"));
      return {
        campana: d.campaign ? { nombre: d.campaign.name, modoLlamasTu: d.policy.handoff.enabled } : null,
        totalEntregados: d.leads.filter((l) => l.handoff).length,
        pendientesDeLlamar: d.leads.filter((l) => l.handoff?.status === "ready").length,
        visitasAgendadas: d.leads.filter((l) => l.handoff?.status === "visit").length,
        interesados: list.slice(0, 10).map((l) => ({ empresa: l.company, sector: l.sector, municipio: l.city, contacto: l.contact, telefono: l.phone,
          estado: l.handoff!.status, resumen: l.handoff!.brief.summary, proponer: l.handoff!.brief.proposal, mejorHora: l.handoff!.brief.bestTime })),
      };
    }),
  }),

  tool({
    name: "meta_ads_analizar", level: "read",
    description: "Analiza la cuenta de Meta Ads (Facebook/Instagram) con el módulo de la agencia: KPIs del periodo frente al anterior, " +
      "qué anuncios pausar, escalar o iterar (con el motivo) y alertas. Sin backend conectado usa la cuenta DEMO (datos ficticios): dilo. " +
      "Escalar o activar son PROPUESTAS: las hace una persona en Ads Manager.",
    schema: z.object({}),
    run: async (_i, ctx) => {
      const r = await ctx.engine.connectors.metaAds.analyze();
      const s = r.summary;
      const k = (n: string) => s.kpis[n]?.value ?? null;
      const order: Record<string, number> = { PAUSAR: 0, ESCALAR: 1, ITERAR: 2 };
      return {
        demo: r.demo, cuenta: s.account.account_name ?? s.account.ad_account_id, moneda: s.account.currency,
        periodo: `${s.period.since ?? "?"} → ${s.period.until ?? "?"}`,
        kpis: { gasto: k("spend"), conversiones: k("conversions"), cpa: k("cpa"), roas: k("roas"), ctr: k("ctr_link"),
          cpaVsAnteriorPct: s.kpis.cpa?.delta ?? null },
        decisiones: r.decision_counts,
        acciones: [...s.decisions].sort((a, b) => (order[a.decision] ?? 9) - (order[b.decision] ?? 9)).slice(0, 6)
          .map((d) => ({ anuncio: d.name, decision: d.decision, gasto: d.spend, cpa: d.cpa, motivo: d.reasons[0] ?? "", accion: d.proposed_action })),
        alertas: s.alerts.slice(0, 4).map((x) => x.text),
        nota: s.note,
      };
    },
  }),

  tool({
    name: "meta_ads_solicitar_campana", level: "act",
    description: "Pide al módulo de Meta Ads una campaña de captación de leads: planifica (economía, arquitectura y copies), la audita " +
      "y, si pasa, la deja PENDIENTE DE APROBACIÓN HUMANA en la cola del backend. No crea ni activa nada en Meta: " +
      "si una persona la aprueba se crea EN PAUSA y la activación se hace en Ads Manager.",
    schema: z.object({
      producto: z.string().min(2).max(120),
      url: z.string().url().max(300),
      presupuesto_diario_eur: z.number().min(5).max(500),
      valor_cliente_eur: z.number().min(1).max(100000).describe("Ingreso medio por cliente (AOV)"),
    }),
    run: async ({ producto, url, presupuesto_diario_eur, valor_cliente_eur }, ctx) => {
      const brief = { product: producto, link: url, daily_budget: presupuesto_diario_eur, aov: valor_cliente_eur };
      const meta = ctx.engine.connectors.metaAds;
      if (meta.platformMode && meta.planCampaign) {
        // Plataforma: plan + auditoría en el servicio; la aprobación es una decisión CRÍTICA de esta empresa
        const plan = await meta.planCampaign(brief);
        if (plan.status !== "LISTO") {
          ctx.actions.push({ tool: "meta_ads_solicitar_campana", summary: `Campaña bloqueada por la auditoría: falta ${(plan.missing ?? []).length || "información"}` });
          return { queued: false, status: "BLOQUEADO", missing: plan.missing, validation: plan.validation };
        }
        const dec = await ctx.engine.requestMetaCampaign(plan, "Jarvis");
        ctx.actions.push({ tool: "meta_ads_solicitar_campana", summary: `Campaña «${plan.summary.campaign ?? producto}» pendiente de tu aprobación (decisión crítica)` });
        return { queued: true, status: "PENDIENTE_APROBACION", decisionId: dec.id, summary: plan.summary,
          note: "Está en la bandeja de decisiones como crítica: al aprobarla se crea en pausa en Meta." };
      }
      const r = await meta.requestCampaign(brief);
      ctx.actions.push({ tool: "meta_ads_solicitar_campana", summary: r.queued
        ? `Campaña «${r.summary?.campaign ?? producto}» en cola de aprobación (#${r.approval_id})`
        : r.status === "BLOQUEADO" ? `Campaña bloqueada por la auditoría: falta ${(r.missing ?? []).length || "información"}` : "Campaña simulada (backend no conectado)" });
      return r;
    },
  }),

  tool({
    name: "cuello_de_botella", level: "read",
    description: "Detecta la etapa del embudo que más frena el crecimiento (teoría de restricciones) y devuelve qué hacer. Úsala para '¿qué mejoro?', '¿cómo crezco?'.",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => findBottleneck(d)),
  }),

  tool({
    name: "ver_politica", level: "read",
    description: "Políticas de autonomía actuales (umbrales, cuotas, presupuesto, auto-resolución).",
    schema: z.object({}),
    run: async (_i, ctx) => read(ctx, (d) => d.policy),
  }),

  // ------------------------------------------------------------------ acciones de bajo riesgo

  tool({
    name: "ejecutar_ciclos", level: "act",
    description: "Avanza el motor N ciclos (1-200).",
    schema: z.object({ n: z.number().int().min(1).max(200) }),
    run: async ({ n }, ctx) => {
      await ctx.engine.runTicks(n);
      const s = await ctx.engine.snapshot();
      ctx.actions.push({ tool: "ejecutar_ciclos", summary: `${n} ciclos ejecutados` });
      return { ok: true, tick: s.metrics.tick, leads: s.metrics.leadsTotal, reuniones: s.metrics.meetings, decisionesPendientes: s.metrics.pendingDecisions };
    },
  }),

  tool({
    name: "piloto_automatico", level: "act",
    description: "Activa o detiene el Auto-Pilot 24/7. Opcionalmente fija la velocidad (ms por ciclo, 250-60000).",
    schema: z.object({ activo: z.boolean(), velocidad_ms: z.number().int().min(250).max(60000).optional() }),
    run: async ({ activo, velocidad_ms }, ctx) => {
      await ctx.engine.setPolicy({ autopilot: activo, ...(velocidad_ms ? { tickMs: velocidad_ms } : {}) });
      ctx.actions.push({ tool: "piloto_automatico", summary: `Auto-Pilot ${activo ? "activado" : "detenido"}${velocidad_ms ? ` (${velocidad_ms} ms)` : ""}` });
      return { ok: true, autopilot: activo };
    },
  }),

  tool({
    name: "pausar_agente", level: "act",
    description: "Pausa un agente (deja de trabajar hasta que se reanude).",
    schema: z.object({ agente: AgentArg, motivo: z.string().max(200).optional() }),
    run: async ({ agente, motivo }, ctx) => {
      const a = await read(ctx, (d) => findAgent(d.agents, agente));
      if (!a) return { error: `No encuentro al agente "${agente}"` };
      if (a.id === "director") return { error: "Jarvis no se pausa a sí mismo desde el chat: usa el botón de su ficha si quieres detener la supervisión." };
      await ctx.engine.setAgentPaused(a.id, true, motivo || "Pausado por Jarvis a petición tuya");
      ctx.actions.push({ tool: "pausar_agente", summary: `${a.name} en pausa` });
      return { ok: true, agente: a.name };
    },
  }),

  tool({
    name: "reanudar_agente", level: "act",
    description: "Reanuda un agente pausado.",
    schema: z.object({ agente: AgentArg }),
    run: async ({ agente }, ctx) => {
      const a = await read(ctx, (d) => findAgent(d.agents, agente));
      if (!a) return { error: `No encuentro al agente "${agente}"` };
      if (!a.pausedBy) return { ok: true, nota: `${a.name} ya estaba trabajando` };
      await ctx.engine.setAgentPaused(a.id, false);
      ctx.actions.push({ tool: "reanudar_agente", summary: `${a.name} reanudado` });
      return { ok: true, agente: a.name };
    },
  }),

  tool({
    name: "resolver_decision", level: "act",
    description: "Resuelve una decisión pendiente con la opción indicada (o la recomendada ★). Las de riesgo alto o crítico NO se ejecutan: se proponen al humano para que confirme.",
    schema: z.object({ id: z.string(), opcion: z.string().optional() }),
    run: async ({ id, opcion }, ctx) => {
      const dec = await read(ctx, (d) => d.decisions.find((x) => x.id === id || x.id.startsWith(id)));
      if (!dec || dec.status !== "pending") return { error: "Esa decisión no existe o ya está resuelta" };
      const opt = dec.options.find((o) => o.id === opcion || (opcion && norm(o.label).includes(norm(opcion)))) ?? dec.options.find((o) => o.recommended) ?? dec.options[0]!;
      if (RISK_ORDER[dec.risk] >= RISK_ORDER.high) {
        const p = propose(ctx, { title: `${dec.title} → ${opt.label}`, detail: dec.context, risk: dec.risk, tool: "resolver_decision_confirmada", input: { id: dec.id, opcion: opt.id } });
        return { propuesta: p.id, nota: `Riesgo ${dec.risk}: necesito tu confirmación con el botón.` };
      }
      await ctx.engine.resolve(dec.id, opt.id, "Resuelto por Jarvis a petición tuya");
      ctx.actions.push({ tool: "resolver_decision", summary: `«${dec.title}» → ${opt.label}` });
      return { ok: true, decision: dec.title, opcion: opt.label };
    },
  }),

  tool({
    name: "resolver_recomendadas", level: "act",
    description: "Resuelve de golpe las decisiones pendientes hasta un nivel de riesgo con su opción recomendada ★. Riesgo bajo: se ejecuta; riesgo medio: se propone para confirmar. Nunca alto ni crítico.",
    schema: z.object({ riesgo_max: z.enum(["low", "medium"]) }),
    run: async ({ riesgo_max }, ctx) => {
      const list = await read(ctx, (d) => d.decisions.filter((x) => x.status === "pending" && RISK_ORDER[x.risk] <= RISK_ORDER[riesgo_max]));
      if (!list.length) return { ok: true, resueltas: 0, nota: "No hay decisiones pendientes en ese nivel" };
      if (riesgo_max === "medium") {
        const p = propose(ctx, { title: `Resolver ${list.length} decisiones (riesgo ≤ medio) con la opción ★`, detail: list.map((x) => `• ${x.title}`).join("\n"),
          risk: "medium", tool: "resolver_recomendadas_confirmado", input: { ids: list.map((x) => x.id) } });
        return { propuesta: p.id, nota: "Incluye riesgo medio: necesito tu confirmación." };
      }
      for (const x of list) {
        const opt = x.options.find((o) => o.recommended) ?? x.options[0]!;
        await ctx.engine.resolve(x.id, opt.id, "Resuelto por Jarvis (recomendada)");
      }
      ctx.actions.push({ tool: "resolver_recomendadas", summary: `${list.length} decisiones de riesgo bajo resueltas` });
      return { ok: true, resueltas: list.length, titulos: list.map((x) => x.title) };
    },
  }),

  tool({
    name: "anadir_al_brain", level: "act",
    description: "Guarda una regla, conocimiento o script en el Shared Brain (para todos o para un agente).",
    schema: z.object({
      categoria: z.enum(["rule", "knowledge", "script"]),
      titulo: z.string().min(1).max(160),
      contenido: z.string().min(1).max(2000),
      agente: z.string().optional().describe("Si se indica, la entrada solo aplica a ese agente"),
    }),
    run: async ({ categoria, titulo, contenido, agente }, ctx) => {
      let scope: "all" | string[] = "all";
      if (agente) {
        const a = await read(ctx, (d) => findAgent(d.agents, agente));
        if (!a) return { error: `No encuentro al agente "${agente}"` };
        scope = [a.id];
      }
      await ctx.engine.brainAdd({ category: categoria, title: titulo, content: contenido, priority: 4, scope });
      ctx.actions.push({ tool: "anadir_al_brain", summary: `Shared Brain: «${titulo}»` });
      return { ok: true };
    },
  }),

  // ------------------------------------------------------------------ requieren confirmación humana

  tool({
    name: "cambiar_politica", level: "confirm",
    description: "Propone cambiar políticas (cuota diaria, presupuesto, umbrales, auto-resolución). Siempre requiere confirmación humana.",
    schema: z.object({
      cuota_diaria: z.number().int().min(0).max(100000).optional(),
      presupuesto_diario_usd: z.number().min(0).max(100000).optional(),
      umbral_rebote_pct: z.number().min(0).max(100).optional(),
      auto_resolver_hasta: z.enum(["none", "low", "medium", "high"]).optional(),
      motivo: z.string().max(300).optional(),
    }),
    run: async (i, ctx) => {
      const parts = [i.cuota_diaria !== undefined && `cuota diaria → ${i.cuota_diaria}`, i.presupuesto_diario_usd !== undefined && `presupuesto → ${i.presupuesto_diario_usd} $`,
        i.umbral_rebote_pct !== undefined && `umbral de rebote → ${i.umbral_rebote_pct}%`, i.auto_resolver_hasta && `auto-resolver hasta → ${i.auto_resolver_hasta}`].filter(Boolean);
      if (!parts.length) return { error: "No se indicó ningún cambio" };
      const p = propose(ctx, { title: `Cambiar política: ${parts.join(", ")}`, detail: i.motivo ?? "", risk: i.auto_resolver_hasta === "high" ? "high" : "medium", tool: "cambiar_politica", input: i });
      return { propuesta: p.id, nota: "Los cambios de política requieren tu confirmación." };
    },
  }),

  tool({
    name: "reiniciar_oficina", level: "confirm",
    description: "Propone reiniciar la oficina a los datos semilla (borra leads, eventos y decisiones). Siempre requiere confirmación.",
    schema: z.object({}),
    run: async (_i, ctx) => {
      const p = propose(ctx, { title: "Reiniciar la oficina (borra leads, eventos y decisiones)", detail: "Irreversible.", risk: "critical", tool: "reiniciar_oficina", input: {} });
      return { propuesta: p.id, nota: "Acción irreversible: requiere tu confirmación." };
    },
  }),
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Ejecuta una propuesta ya confirmada por el humano. */
export async function executeProposal(engine: Engine, p: JarvisProposal): Promise<string> {
  const i = p.input as Record<string, unknown>;
  switch (p.tool) {
    case "resolver_decision_confirmada":
      await engine.resolve(String(i.id), String(i.opcion), "Confirmado por humano (propuesta de Jarvis)");
      return "Decisión resuelta";
    case "resolver_recomendadas_confirmado": {
      let n = 0;
      for (const id of i.ids as string[]) {
        const dec = await engine.store.read((d) => d.decisions.find((x) => x.id === id));
        if (!dec || dec.status !== "pending") continue;
        const opt = dec.options.find((o) => o.recommended) ?? dec.options[0]!;
        await engine.resolve(dec.id, opt.id, "Confirmado por humano (propuesta de Jarvis)");
        n++;
      }
      return `${n} decisiones resueltas`;
    }
    case "cambiar_politica":
      await engine.setPolicy({
        ...(i.cuota_diaria !== undefined ? { dailySendCap: Number(i.cuota_diaria) } : {}),
        ...(i.presupuesto_diario_usd !== undefined ? { dailyBudgetUsd: Number(i.presupuesto_diario_usd) } : {}),
        ...(i.auto_resolver_hasta ? { autoResolveMaxRisk: i.auto_resolver_hasta as "none" } : {}),
        ...(i.umbral_rebote_pct !== undefined ? { thresholds: { bounceRatePct: Number(i.umbral_rebote_pct) } } : {}),
      });
      return "Política actualizada";
    case "reiniciar_oficina":
      await engine.setPolicy({ autopilot: false });
      await engine.reset();
      return "Oficina reiniciada";
    default:
      throw new Error(`Propuesta desconocida: ${p.tool}`);
  }
}
