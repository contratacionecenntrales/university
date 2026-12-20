// Intérprete local de Jarvis (modo simulación, sin LLM): entiende órdenes habituales en español
// y usa EXACTAMENTE las mismas herramientas que Claude, con las mismas salvaguardas.
import type { Engine } from "@/orchestrator/engine";

import { findAgent, TOOL_BY_NAME, type ToolContext } from "./tools";

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[¿?¡!.,;]/g, " ").replace(/\s+/g, " ").trim();
const NUM_WORDS: Record<string, number> = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cinco: 5, diez: 10, veinte: 20, cincuenta: 50, cien: 100 };

async function run<T = Record<string, unknown>>(name: string, input: unknown, ctx: ToolContext): Promise<T> {
  const t = TOOL_BY_NAME.get(name)!;
  return (await t.run(t.schema.parse(input), ctx)) as T;
}

const RISK_ES: Record<string, string> = { low: "bajo", medium: "medio", high: "alto", critical: "crítico" };
const STAGE_ES: Record<string, string> = { sourced: "captados", enriched: "enriquecidos", verified: "verificados", qualified: "cualificados",
  contacted: "contactados", replied: "respondieron", meeting: "con reunión", won: "ganados", lost: "perdidos", disqualified: "descartados", unsubscribed: "bajas" };

const HELP = "Puedo, por ejemplo: «¿cómo vamos?», «¿cuánto facturamos?», «¿cuál es mi cuello de botella?», «¿qué fuente rinde más?», «clientes en riesgo», «informe semanal», «¿a quién llamo hoy?», «¿cómo van los anuncios de Meta?», «¿qué decisiones hay?», «aprueba las de bajo riesgo», «pausa el email», " +
  "«reanuda el agente de voz», «¿qué hace el copywriter?», «lanza 50 ciclos», «activa el piloto automático», «busca clínicas en Madrid», " +
  "«¿cómo va el test A/B?», «recuerda: no contactar academias los viernes» o «sube la cuota diaria a 400» (te lo propongo para confirmar).";

export async function interpret(engine: Engine, raw: string, ctx: ToolContext): Promise<string> {
  const t = norm(raw);
  const agents = await engine.store.read((d) => d.agents);

  // ayuda / saludo
  if (/^(ayuda|help|que puedes hacer|que sabes hacer|comandos)/.test(t)) return HELP;

  // reinicio (siempre propuesta)
  if (/(reinicia|resetea|borra todo|empezar de cero)/.test(t)) {
    await run("reiniciar_oficina", {}, ctx);
    return "Eso borraría leads, eventos y decisiones. Te lo dejo propuesto: confírmalo con el botón si de verdad quieres empezar de cero.";
  }

  // piloto automático
  if (/(piloto|autopilot|auto pilot|24 ?7)/.test(t)) {
    const off = /(para|apaga|deten|desactiva|stop|pausa|quita)/.test(t);
    const ms = t.match(/(\d+)\s*(ms|milisegundos)/)?.[1] ?? (t.match(/cada\s*(\d+(?:[.,]\d+)?)\s*s/)?.[1] ? String(Math.round(Number(t.match(/cada\s*(\d+(?:[.,]\d+)?)\s*s/)![1]!.replace(",", ".")) * 1000)) : undefined);
    await run("piloto_automatico", { activo: !off, ...(ms ? { velocidad_ms: Math.min(60000, Math.max(250, Number(ms))) } : {}) }, ctx);
    return off ? "Auto-Pilot detenido. El equipo queda a la espera de tus órdenes." : `Auto-Pilot activado${ms ? ` a un ciclo cada ${ms} ms` : ""}. El equipo trabaja solo; te aviso de lo importante.`;
  }

  // ciclos
  const cyc = t.match(/(ejecuta|lanza|avanza|corre|haz|simula)\s+(\d+|un|uno|una|dos|tres|cinco|diez|veinte|cincuenta|cien)?\s*(ciclos?|ticks?|vueltas?)/);
  if (cyc) {
    const n = Math.min(200, Math.max(1, cyc[2] ? Number(cyc[2]) || NUM_WORDS[cyc[2]] || 1 : 1));
    const r = await run<{ tick: number; leads: number; reuniones: number; decisionesPendientes: number }>("ejecutar_ciclos", { n }, ctx);
    return `Hecho: ${n} ciclos. Vamos por el tick ${r.tick} con ${r.leads} leads y ${r.reuniones} reuniones. ` +
      (r.decisionesPendientes ? `Tienes ${r.decisionesPendientes} decisiones pendientes.` : "Sin decisiones pendientes.");
  }

  // aprobar en bloque
  if (/(aprueba|resuelve|acepta|decide).*(todas|bajo riesgo|riesgo bajo|recomendad|pendientes)/.test(t) || /^(aprueba|resuelve) (lo|las) de (bajo|medio)/.test(t)) {
    const medium = /(medio|media)/.test(t);
    const r = await run<{ resueltas?: number; titulos?: string[]; propuesta?: string; nota?: string }>("resolver_recomendadas", { riesgo_max: medium ? "medium" : "low" }, ctx);
    if (r.propuesta) return `Incluye decisiones de riesgo medio, así que te las dejo propuestas para que las confirmes. Las de riesgo alto o crítico siempre las decides tú.`;
    if (!r.resueltas) return "No hay decisiones de riesgo bajo pendientes. " + (await pendingSummary(ctx));
    return `He resuelto ${r.resueltas} decisiones de riesgo bajo con la opción recomendada: ${r.titulos!.slice(0, 4).join("; ")}${r.titulos!.length > 4 ? "…" : ""}. ` + (await pendingSummary(ctx, true));
  }

  // Interesados listos (campaña en modo «llamas tú»)
  if (/(interesad|a quien llamo|a quién llamo|a quien llamar|leads? (listos|calientes)|que visitas|visitas? (tengo|hay)|campana)/.test(t) &&
    !/(meta|facebook|instagram|anuncio|\bads\b|publicidad)/.test(t)) {
    const r = await run<{ campana: { nombre: string } | null; pendientesDeLlamar: number; visitasAgendadas: number; totalEntregados: number;
      interesados: { empresa: string; sector: string; municipio: string; contacto: string; telefono: string | null; estado: string; resumen: string; mejorHora: string | null }[] }>("interesados_listos", {}, ctx);
    if (!r.campana && !r.totalEntregados) return "No hay ninguna campaña activa. Aplica la campaña de Asturias en Ajustes → Empresa y te iré pasando solo los interesados reales.";
    if (!r.pendientesDeLlamar) return `Ahora mismo no hay interesados pendientes de llamar. Llevamos ${r.totalEntregados} entregados y ${r.visitasAgendadas} visitas agendadas. Te aviso en cuanto entre el siguiente.`;
    const top = r.interesados.filter((x) => x.estado === "ready").slice(0, 3)
      .map((x) => `${x.empresa} (${x.sector}, ${x.municipio})${x.telefono ? `, teléfono ${x.telefono}` : ""}${x.mejorHora ? `, mejor ${x.mejorHora}` : ""}`);
    return `Tienes ${r.pendientesDeLlamar} interesado${r.pendientesDeLlamar === 1 ? "" : "s"} listo${r.pendientesDeLlamar === 1 ? "" : "s"} para llamar: ${top.join("; ")}. Las fichas de visita están en «Interesados».`;
  }

  // Meta Ads (módulo de la agencia)
  if (/(meta ads|facebook ads|instagram ads|\bfacebook\b|\binstagram\b|anuncios|campanas? (de|en) (meta|facebook|instagram)|publicidad (de|en) meta|\bads\b)/.test(t)) {
    if (/(crea|lanza|monta|prepara|hazme|quiero) .*(campana|anuncio)/.test(t)) {
      return "Para preparar una campaña de Meta Ads necesito: producto, URL de destino, presupuesto diario y valor medio de un cliente. " +
        "La planifico, la audito y la dejo pendiente de tu aprobación; si la apruebas se crea EN PAUSA y la activas tú en Ads Manager.";
    }
    const m = await run<{ demo: boolean; cuenta: string; moneda: string | null; periodo: string; kpis: { gasto: number | null; conversiones: number | null; cpa: number | null; roas: number | null; cpaVsAnteriorPct: number | null };
      decisiones: Record<string, number>; acciones: { anuncio: string; decision: string; motivo: string }[]; alertas: string[] }>("meta_ads_analizar", {}, ctx);
    const cur = m.moneda ?? "€";
    const n = (x: number | null, d = 0) => (x === null ? "—" : x.toLocaleString("es-ES", { maximumFractionDigits: d }));
    const pick = (d: string) => m.acciones.filter((x) => x.decision === d).map((x) => x.anuncio);
    const pausar = pick("PAUSAR"), escalar = pick("ESCALAR");
    return `${m.demo ? "(Cuenta DEMO con datos ficticios: conecta el backend y tu cuenta para ver la real.) " : ""}` +
      `Meta Ads, ${m.periodo}: ${n(m.kpis.gasto)} ${cur} invertidos, ${n(m.kpis.conversiones)} conversiones, CPA ${n(m.kpis.cpa, 2)} ${cur}` +
      `${m.kpis.cpaVsAnteriorPct !== null ? ` (${m.kpis.cpaVsAnteriorPct > 0 ? "+" : ""}${n(m.kpis.cpaVsAnteriorPct, 0)}% frente al periodo anterior)` : ""} y ROAS ${n(m.kpis.roas, 2)}. ` +
      `${pausar.length ? `Pausaría: ${pausar.join(", ")}. ` : ""}${escalar.length ? `Candidatos a escalar (lo apruebas tú): ${escalar.join(", ")}. ` : ""}` +
      `${m.alertas[0] ? `Alerta principal: ${m.alertas[0]}.` : ""}`;
  }

  // negocio (modelo de dinero)
  if (/(cuello de botella|que mejoro|que deberia mejorar|como crezco|como crecer|como gano mas|como vendo mas|que hago para (crecer|vender)|consejo|restriccion)/.test(t)) {
    const b = await run<{ constraint: string; title: string; metric: string; advice: string[] }>("cuello_de_botella", {}, ctx);
    if (b.constraint === "datos") return `${b.title}. ${b.advice[0]}`;
    return `Tu cuello de botella ahora mismo: ${b.title.toLowerCase()} (${b.metric}). Arregla solo eso antes de tocar nada más. ` +
      `Primero: ${b.advice[0]} Después: ${b.advice[1] ?? ""}`;
  }
  if (/(factur|cuanto (ganamos|gano|llevamos|ingresamos|cobramos)|ingres|mrr|\bcaja\b|dinero|economia|numeros del negocio|\bcac\b|\bltv\b|ltgp|rentab|beneficio)/.test(t)) {
    const e = await run<{ clients: number; cashEur: number; mrrEur: number; ltgpPerClientEur: number; cacEur: number; ltgpToCac: number; paybackMonths: number;
      palancas: { upsells: number; downsells: number; referidos: number; reactivados: number; asistenciaPct: number | null } }>("economia_negocio", {}, ctx);
    if (!e.clients) return "Aún no hay clientes cerrados: deja trabajar al equipo unos ciclos y te doy las cuentas.";
    const eur = (n: number) => `${Math.round(n).toLocaleString("es-ES")} €`;
    const verdict = e.ltgpToCac >= 3 ? "por encima de 3 a 1: puedes meter más volumen con tranquilidad" : e.ltgpToCac >= 1 ? "por debajo de 3 a 1: ojo, mejora oferta o conversión antes de escalar" : "por debajo de 1: cada cliente cuesta más de lo que deja, para y arregla la oferta";
    return `${e.clients} clientes, ${eur(e.cashEur)} cobrados y ${eur(e.mrrEur)} de MRR. Cada cliente deja ${eur(e.ltgpPerClientEur)} de beneficio bruto y cuesta ${eur(e.cacEur)} conseguirlo: ` +
      `ratio ${e.ltgpToCac} a 1, ${verdict}. Palancas: ${e.palancas.upsells} upsells, ${e.palancas.downsells} downsells, ${e.palancas.referidos} referidos y ${e.palancas.reactivados} reactivaciones` +
      (e.palancas.asistenciaPct !== null ? `; asistencia a reuniones del ${e.palancas.asistenciaPct}%.` : ".");
  }

  // informe semanal
  if (/(informe|resumen) (semanal|de la semana)|como fue la semana|balance semanal/.test(t)) {
    const c = await run<{ ultimoInforme: string | null }>("clientes", {}, ctx);
    if (c.ultimoInforme) return c.ultimoInforme;
    return "El primer informe semanal llega al completar 7 días de trabajo. Mientras tanto: " + (await overview(ctx, false));
  }
  // por fuente / sector
  const seg = t.match(/(que|cual|cuales).*(fuente|sector|canal)(es)?.*(mejor|mas|rinde|factura|convierte)|(rendimiento|resultados) por (fuente|sector)/);
  if (seg) {
    const por = /sector/.test(t) ? "sector" : "fuente";
    const rows = await run<{ segmento: string; clientes: number; ingresos: number; ingresoPorContacto: number; contactados: number }[]>("rendimiento_por_segmento", { por }, ctx);
    const valid = rows.filter((r) => r.contactados >= 10);
    if (!valid.length) return `Aún no hay datos suficientes por ${por}.`;
    const best = [...valid].sort((a, b) => b.ingresoPorContacto - a.ingresoPorContacto)[0]!;
    return `Por ${por}, lo que más rinde por cada contacto es ${best.segmento}: ${best.ingresoPorContacto} € por contacto y ${best.clientes} clientes. ` +
      `Ranking por ingresos: ${valid.slice(0, 4).map((r) => `${r.segmento} ${r.ingresos.toLocaleString("es-ES")} €`).join(", ")}. Pon más volumen donde más rinde cada contacto.`;
  }
  // clientes y bajas
  if (/(clientes? en riesgo|bajas|churn|cartera|retencion|cuantos clientes)/.test(t)) {
    const c = await run<{ active: number; churned: number; atRisk: number; avgHealth: number | null; annual: number; testimonials: number; enRiesgo: { empresa: string; salud: number }[] }>("clientes", {}, ctx);
    if (!c.active && !c.churned) return "Aún no hay clientes.";
    return `${c.active} clientes activos, ${c.churned} bajas, ${c.annual} con pago anual y ${c.testimonials} testimonios. Salud media ${c.avgHealth ?? "—"}/100. ` +
      (c.atRisk ? `En riesgo: ${c.enRiesgo.slice(0, 4).map((x) => `${x.empresa} (${x.salud})`).join(", ")}. Te recomiendo una llamada de éxito ya.` : "Ninguno en riesgo ahora mismo.");
  }

  // decisiones pendientes
  if (/(decision|decisiones|aprobaciones|que tengo que decidir|que hay pendiente|pendientes)/.test(t)) return pendingSummary(ctx);

  // pausar / reanudar agente
  const pause = t.match(/^(pausa|para|deten|frena|congela)\s+(a |al |el |la )?(.+)/);
  if (pause) {
    const r = await run<{ ok?: boolean; agente?: string; error?: string }>("pausar_agente", { agente: pause[3]!, motivo: "Pausado por Jarvis a petición tuya" }, ctx);
    return r.error ?? `${r.agente} en pausa. Dime «reanuda ${r.agente!.toLowerCase()}» cuando quieras que siga.`;
  }
  const resume = t.match(/^(reanuda|reactiva|despausa|vuelve a activar|activa)\s+(a |al |el |la )?(.+)/);
  if (resume) {
    const r = await run<{ ok?: boolean; agente?: string; nota?: string; error?: string }>("reanudar_agente", { agente: resume[3]! }, ctx);
    return r.error ?? r.nota ?? `${r.agente} vuelve a trabajar.`;
  }

  // recordar en el Shared Brain
  const remember = raw.match(/^\s*(recuerda|apunta|guarda|anota|nueva regla|regla)\s*(que|esto)?\s*[:,-]?\s*(.+)$/i);
  if (remember) {
    const content = remember[3]!.trim();
    await run("anadir_al_brain", { categoria: "rule", titulo: content.slice(0, 60), contenido: content }, ctx);
    return `Anotado en el Shared Brain como regla para todo el equipo: «${content}». Lo tendrán en cuenta desde el próximo ciclo.`;
  }

  // cambios de política (propuesta)
  const pol = t.match(/(sube|baja|cambia|pon|ajusta|fija).*(cuota|presupuesto|umbral|rebote)\D*(\d+(?:[.,]\d+)?)/);
  if (pol) {
    const v = Number(pol[3]!.replace(",", "."));
    const input = /cuota/.test(t) ? { cuota_diaria: Math.round(v) } : /presupuesto/.test(t) ? { presupuesto_diario_usd: v } : { umbral_rebote_pct: v };
    await run("cambiar_politica", { ...input, motivo: raw }, ctx);
    return "Te lo dejo propuesto: los cambios de política los confirmas tú con el botón.";
  }

  // experimentos
  if (/(experimento|test a ?b|a\/b|variante)/.test(t)) {
    const ex = await run<{ nombre: string; estado: string; ganadora: string | null; variantes: { v: string; asunto: string; enviados: number; respuestas: number; tasaPct: number }[] }[]>("ver_experimentos", {}, ctx);
    if (!ex.length) return "Aún no hay experimentos: el Copywriter creará el primero en el próximo ciclo.";
    const cur = ex.at(-1)!;
    return `${cur.nombre} (${cur.estado === "running" ? "en curso" : "decidido"}): ` +
      cur.variantes.map((v) => `${v.v} ${v.respuestas}/${v.enviados} (${v.tasaPct}%)`).join(" vs ") +
      (cur.ganadora ? `. Ganadora: ${cur.ganadora}.` : ". Aún sin ganadora: el Tests A/B espera a tener muestra suficiente.");
  }

  // leads
  const lq = t.match(/(busca|encuentra|leads? de|empresas? de|clientes? de)\s+(.+)/);
  if (lq) {
    const q = lq[2]!.replace(/^(leads?|empresas?|clientes?)\s+(de|en)?\s*/, "").replace(/\s+en\s+/, " ").trim();
    const words = q.split(" ").filter((w) => w.length > 2);
    let r = await run<{ total: number; leads: { empresa: string; sector: string; ciudad: string; etapa: string; score: number }[] }>("buscar_leads", { texto: q, limite: 6 }, ctx);
    if (!r.total && words.length > 1) r = await run("buscar_leads", { texto: words[0], limite: 6 }, ctx);
    if (!r.total) return `No encuentro leads que coincidan con «${q}».`;
    return `${r.total} leads encontrados. Los primeros: ` + r.leads.map((l) => `${l.empresa} (${l.ciudad}, ${STAGE_ES[l.etapa] ?? l.etapa}, score ${l.score})`).join("; ") + ".";
  }

  // agente concreto
  const ag = t.match(/(que hace|que tal|como va|como esta|estado de|info de|hablame de|que pasa con)\s+(el |la |al )?(.+)/);
  const agent = ag ? findAgent(agents, ag[3]!) : agents.find((a) => t === a.id || t === norm(a.name));
  if (agent) {
    const r = await run<{ nombre: string; estado: string; tarea: string | null; pausa: string | null; kpi: string; tareas: number; errores: number; actividad: string[] }>("ver_agente", { agente: agent.id }, ctx);
    const est: Record<string, string> = { working: "trabajando", idle: "en espera", paused: "en pausa", learning: "aprendiendo", needs_decision: "esperando una decisión tuya" };
    return `${r.nombre} está ${est[r.estado] ?? r.estado}${r.pausa ? ` (${r.pausa})` : r.tarea ? `: ${r.tarea}` : ""}. ${r.kpi.charAt(0).toUpperCase() + r.kpi.slice(1)}, ${r.tareas} tareas y ${r.errores} errores.` +
      (r.actividad.length ? ` Lo último: ${r.actividad.slice(-2).map((a) => a.replace(/^#\d+ /, "")).join("; ")}.` : "");
  }

  // resumen general (también saludo y fallback razonable)
  if (/(como vamos|como va todo|resumen|estado|informe|briefing|novedades|que tal|hola|buenas|buenos dias|buenas tardes)/.test(t)) return overview(ctx, /^(hola|buenas|buenos)/.test(t));

  return `No te he entendido del todo (en simulación entiendo órdenes concretas; con la clave de Claude entenderé cualquier cosa). ${HELP}`;
}

async function overview(ctx: ToolContext, greet: boolean): Promise<string> {
  const r = await run<{
    tick: number; autopilot: boolean;
    kpis: { leads: number; enviadosHoy: number; cuotaDiaria: number; respuestaPct: number; rebotePct: number; reuniones: number; ganados: number; costeHoyUsd: number };
    pausados: { agente: string; motivo: string }[]; decisionesPendientes: { total: number; porRiesgo: Record<string, number> }; avisosRecientes: string[];
  }>("resumen_oficina", {}, ctx);
  const k = r.kpis;
  const parts = [
    `${greet ? "Hola. " : ""}Vamos por el tick ${r.tick}, con el Auto-Pilot ${r.autopilot ? "activo" : "detenido"}.`,
    `${k.leads} leads en el Vault, ${k.enviadosHoy}/${k.cuotaDiaria} envíos hoy, ${k.respuestaPct}% de respuesta y ${k.rebotePct}% de rebote.`,
    `Llevamos ${k.reuniones} reuniones y ${k.ganados} clientes ganados; gasto de hoy ${k.costeHoyUsd} $.`,
  ];
  const urgent = (r.decisionesPendientes.porRiesgo.high ?? 0) + (r.decisionesPendientes.porRiesgo.critical ?? 0);
  if (r.decisionesPendientes.total) parts.push(`Tienes ${r.decisionesPendientes.total} decisiones pendientes${urgent ? ` (${urgent} de riesgo alto)` : ""}.`);
  if (r.pausados.length) parts.push(`En pausa: ${r.pausados.map((p) => `${p.agente} — ${p.motivo}`).join("; ")}.`);
  if (r.avisosRecientes.length) parts.push(`Último aviso: ${r.avisosRecientes.at(-1)}.`);
  return parts.join(" ");
}

async function pendingSummary(ctx: ToolContext, short = false): Promise<string> {
  const list = await run<{ id: string; titulo: string; riesgo: string; opciones: { etiqueta: string }[] }[]>("listar_decisiones", {}, ctx);
  if (!list.length) return "No hay decisiones pendientes: todo en marcha.";
  if (short) return list.length === 1 ? "Queda 1 pendiente que requiere tu criterio." : `Quedan ${list.length} pendientes que requieren tu criterio.`;
  return (list.length === 1 ? "Tienes 1 decisión pendiente: " : `Tienes ${list.length} decisiones pendientes: `) + list.slice(0, 5).map((x) => `«${x.titulo}» (riesgo ${RISK_ES[x.riesgo]}; recomendada: ${x.opciones.find((o) => o.etiqueta.endsWith("★"))?.etiqueta.replace(" ★", "") ?? x.opciones[0]?.etiqueta})`).join("; ") +
    (list.length > 5 ? "…" : ".") + " Puedo resolver las de riesgo bajo si me lo pides; las de riesgo alto las decides tú.";
}
