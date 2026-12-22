// Comportamiento de cada agente en un tick. Cada agente trabaja sobre su cola
// (leads en una etapa), respeta su capacidad, bloquea los leads que toca y deja
// traza de todo (eventos, coste, historial del lead).
import { contextFor, findScript, upsertByTitle } from "@/brain/shared-brain";
import type { AgentKind, Experiment, Lead, Variant } from "@/domain/types";
import { OFFERS } from "@/domain/offers";
import { probBest, thompsonPick } from "@/lib/bandit";
import { blendScore } from "@/lib/learner";
import { markInterested } from "@/orchestrator/goals";
import { networkPrior } from "@/orchestrator/network";
import { createRng, fakeCompany, fakeContact, SECTOR_AFFINITY, slug, uid } from "@/lib/sim";
import { addUpsell, closeDeal, pickOfferVariant, revenuePerOffer } from "@/orchestrator/money";
import { track } from "@/orchestrator/usage";
import { sectorOf } from "@/campaigns/asturias";
import { emailBasis, voiceBasis } from "@/compliance/rules";
import { campaignEmail, handoffAgent, hookResearcher, intentAnalyst } from "./campaign";
import {
  agent, charge, claim, countFunnel, createDecision, did, emit, fail, isSuppressed, learnOutcome, moveLead, queue, release, suppress, waited, type TickCtx,
} from "@/orchestrator/context";

import { ObjectionResponse, VariantDraft } from "./schemas";

type Behavior = (ctx: TickCtx, agentId: string) => Promise<void>;

const PERSONAL = new Set(["gmail.com", "hotmail.com", "hotmail.es", "outlook.com", "yahoo.es", "yahoo.com", "icloud.com"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const cap = (ctx: TickCtx, id: string) => agent(ctx, id).capacity;
const affinity = (sector: string) => SECTOR_AFFINITY[sector as keyof typeof SECTOR_AFFINITY] ?? 1;

function domainOf(lead: Pick<Lead, "email" | "metadata">): string | null {
  if (lead.email) return lead.email.split("@")[1]?.toLowerCase() ?? null;
  const w = lead.metadata.website;
  return typeof w === "string" ? w.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!.toLowerCase() : null;
}

/** Frase obligatoria al empezar cada llamada (transparencia de la IA). Va siempre delante del guion. */
export const AI_DISCLOSURE = "INSTRUCCIÓN OBLIGATORIA: empieza la llamada diciendo que eres un asistente de inteligencia artificial que llama en nombre de la empresa, " +
  "y ofrece hablar con una persona si el interlocutor lo prefiere. Si te piden no volver a llamar, confírmalo y despídete.";

/** Pool de fuentes que el Investigador puede abrir (incluye alguna de mala calidad, como en la vida real). */
const SOURCE_POOL = [
  { id: "directorio-colegios", name: "Directorio colegios profesionales", quality: 0.93 },
  { id: "directorio-antiguo", name: "Directorio sectorial antiguo", quality: 0.35 },
  { id: "linkedin-sales", name: "LinkedIn Sales Navigator (export)", quality: 0.9 },
  { id: "lista-comprada-2019", name: "Lista comprada 2019", quality: 0.25 },
  { id: "camaras-comercio", name: "Cámaras de comercio", quality: 0.88 },
];

// =============================================================== palancas de dinero (Hormozi)

/** Pérdida "blanda" (no dijo que no): candidata a reactivación más adelante. */
function softLose(ctx: TickCtx, lead: Lead, agentId: string, detail: string): void {
  lead.metadata.softLost = true;
  lead.metadata.lostTick = ctx.tick;
  lead.metadata.lostAt = ctx.now;
  moveLead(ctx, lead, "lost", agentId, detail);
}

/** Speed to lead: tiempo entre la respuesta del lead y la primera acción del equipo (ticks o minutos). */
function markSpeed(ctx: TickCtx, lead: Lead): void {
  if (lead.metadata.firstResponseTick !== undefined || typeof lead.metadata.repliedTick !== "number") return;
  lead.metadata.firstResponseTick = ctx.tick;
  const elapsed = ctx.mode === "simulation" ? ctx.tick - lead.metadata.repliedTick
    : Math.max(0, (Date.parse(ctx.now) - Date.parse(String(lead.metadata.repliedAt ?? ctx.now))) / 60000);
  ctx.d.counters.money.speedSum += elapsed;
  ctx.d.counters.money.speedCount += 1;
}

/** Prueba social: testimonios de clientes del mismo sector (y totales). */
function socialProof(ctx: TickCtx, sector: string): { sector: number; total: number } {
  let s = 0, t = 0;
  for (const c of ctx.d.clients) if (c.testimonial) { t++; if (c.sector === sector) s++; }
  return { sector: s, total: t };
}

/** Demostración con campaña: empresa del sector y municipio de la campaña (sin ciudades de otras regiones en el nombre). */
function campaignize<T extends { company: string; sector: string; city: string }>(ctx: TickCtx, c: T, sectorKey?: string): T {
  const camp = ctx.d.campaign;
  if (!camp || ctx.mode !== "simulation") return c;
  const sector = (sectorKey && sectorOf(camp, sectorKey)) || ctx.rng.pick(camp.sectors);
  const base = c.company.endsWith(` ${c.city}`) ? c.company.slice(0, -(c.city.length + 1)) : c.company;
  // Nombre coherente con el sector de la campaña (simulación): «Clínica Dental Ribera», no «Talleres Ribera» para una academia
  const prefixes = SIM_PREFIX[sector.key];
  const company = prefixes ? `${ctx.rng.pick(prefixes)} ${base.split(" ").at(-1)}` : base;
  const out = { ...c, company, sector: sector.label, city: ctx.rng.pick(camp.municipalities) };
  // Dominio coherente con el nombre nuevo (si lo tenía, es simulado)
  if ("domain" in out && out.domain && company !== base) (out as { domain: string }).domain = `${slug(company)}${ctx.rng.int(1, 99)}.es`;
  return out;
}
const SIM_PREFIX: Record<string, string[]> = {
  hosteleria: ["Hotel Rural", "Casa de Aldea", "Sidrería", "Restaurante", "Apartamentos"],
  "clinicas-dentales": ["Clínica Dental", "Dental", "Odontología"],
  fisioterapia: ["Fisio", "Fisioterapia", "Centro de Fisioterapia"],
  veterinarias: ["Clínica Veterinaria", "Veterinaria", "Hospital Veterinario"],
  asesorias: ["Asesoría", "Gestoría", "Asesores"],
  abogados: ["Abogados", "Bufete", "Despacho"],
  inmobiliarias: ["Inmobiliaria", "Fincas", "Casas"],
  talleres: ["Talleres", "Taller", "Automoción"],
  reformas: ["Reformas", "Construcciones", "Obras"],
  industria: ["Metalúrgica", "Calderería", "Industrias"],
  agroalimentario: ["Quesería", "Conservas", "Lácteos"],
  academias: ["Academia", "Centro de Estudios", "Escuela"],
};

/** Lead magnet: la auditoría gratuita atrae leads que YA piden reunión (inbound). Solo en simulación: en real llegan por webhook. */
function inboundLeads(ctx: TickCtx, id: string): void {
  const g = ctx.d.policy.growth;
  if (ctx.mode !== "simulation" || !g.leadMagnet || g.inboundPerDay <= 0) return;
  const perTick = g.inboundPerDay / Math.max(1, ctx.d.policy.simTicksPerDay);
  if (!ctx.rng.chance(Math.min(1, perTick))) return;
  let src = ctx.d.sources.find((s) => s.id === "lead-magnet");
  if (!src) {
    src = { id: "lead-magnet", name: `Lead magnet: ${OFFERS.attraction.name}`, active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: ctx.tick };
    ctx.d.sources.push(src);
  }
  if (!src.active) return;
  const c = campaignize(ctx, fakeCompany(ctx.rng));
  if (ctx.d.leads.some((l) => l.metadata.website === `https://${c.domain}`)) return;
  track(ctx.d, "leads", 1, ctx.now);
  ctx.d.leads.push({
    id: uid("lead"), company: c.company, contact: fakeContact(ctx.rng), email: `${ctx.rng.pick(["info", "hola", "direccion"])}@${c.domain}`,
    phone: ctx.rng.chance(0.7) ? `+34 6${ctx.rng.int(10, 99)} ${ctx.rng.int(100, 999)} ${ctx.rng.int(100, 999)}` : null,
    sector: c.sector, city: c.city, employees: c.employees, channel: "email", stage: "sourced", score: 0, source: "lead-magnet",
    variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null, lockedBy: null, lockUntilTick: null,
    history: [{ at: ctx.now, agentId: id, action: "inbound", detail: `pidió: ${OFFERS.attraction.name}` }],
    metadata: { website: `https://${c.domain}`, inbound: true }, createdAt: ctx.now, updatedAt: ctx.now,
  });
  src.leads += 1;
  ctx.d.counters.money.inbound += 1;
  emit(ctx, { agentId: id, type: "task", message: `Inbound: ${c.company} pide la auditoría gratuita` });
}

const NON_PROSPECTABLE = new Set(["referidos", "lead-magnet"]);

const KEEP_ON_REACTIVATION = new Set(["website", "softLost", "lostTick", "lostAt", "reactivated", "referredBy"]);

const isPriceObjection = (o: string) => /caro|precio|presupuesto|coste|dinero|no (nos )?lo podemos/i.test(o);

// =============================================================== COMMAND

const strategist: Behavior = async (ctx, id) => {
  if (ctx.tick % 10 !== 0) return;
  const stats = new Map<string, { contacted: number; replied: number }>();
  for (const l of ctx.d.leads) {
    if (l.touches === 0) continue;
    const s = stats.get(l.sector) ?? { contacted: 0, replied: 0 };
    s.contacted++;
    if (["replied", "meeting", "won"].includes(l.stage) || l.metadata.replied === true) s.replied++;
    stats.set(l.sector, s);
  }
  const ranked = [...stats.entries()].filter(([, s]) => s.contacted >= 15)
    .map(([sector, s]) => ({ sector, rate: s.replied / s.contacted })).sort((a, b) => b.rate - a.rate);
  if (ranked.length < 3) return;
  const top = ranked.slice(0, 3);
  upsertByTitle(ctx.d, {
    category: "knowledge", title: "Segmentos prioritarios", priority: 4, tags: top.map((t) => t.sector),
    content: `Priorizar: ${top.map((t) => `${t.sector} (${(t.rate * 100).toFixed(1)}% respuesta)`).join(", ")}. ` +
      `Menor rendimiento: ${ranked.at(-1)!.sector}.`,
  }, id, ctx.now);
  did(ctx, id, `Repriorizando segmentos: ${top[0]!.sector} en cabeza`);
  agent(ctx, id).metrics.kpiValue = top.length;
};

const researcher: Behavior = async (ctx, id) => {
  const active = ctx.d.sources.filter((s) => s.active).length;
  agent(ctx, id).metrics.kpiValue = active;
  if (ctx.mode === "live") {
    // En real no se inventan fuentes: se analizan las que entregan leads (webhook o ingesta)
    if (ctx.tick % 10 === 0) did(ctx, id, active ? `Vigilando ${active} fuente${active === 1 ? "" : "s"} de leads` : "Sin fuentes de leads: conecta una en Ajustes → Conexiones", 0);
    return;
  }
  if (ctx.rng.chance(active < 3 ? 0.15 : 0.03)) {
    const candidate = SOURCE_POOL.find((p) => !ctx.d.sources.some((s) => s.id === p.id));
    if (!candidate) return;
    ctx.d.sources.push({ ...candidate, active: true, leads: 0, sent: 0, bounces: 0, openedTick: ctx.tick });
    did(ctx, id, `Nueva fuente abierta: ${candidate.name}`);
    emit(ctx, { agentId: id, type: "task", message: `Fuente añadida: ${candidate.name}`, payload: { sourceId: candidate.id } });
  } else if (ctx.tick % 4 === 0) {
    did(ctx, id, "Investigando mercados y fuentes", 0);
  }
};

const analyst: Behavior = async (ctx, id) => {
  if (ctx.tick % 3 !== 0) return;
  const meetings = ctx.d.leads.filter((l) => l.stage === "meeting" || l.stage === "won").length;
  const cpm = meetings ? ctx.d.counters.costTotalUsd / meetings : 0;
  agent(ctx, id).metrics.kpiValue = Math.round(cpm * 100) / 100;
  did(ctx, id, `Coste por reunión: ${cpm.toFixed(2)} $`);
};

// =============================================================== LEAD GENERATION

const prospector: Behavior = async (ctx, id) => {
  inboundLeads(ctx, id);
  // Referidos y lead magnet no se "prospectan": sus leads llegan solos (clientes y formulario)
  const sources = ctx.d.sources.filter((s) => s.active && !NON_PROSPECTABLE.has(s.id));
  if (!sources.length) return;
  if (ctx.d.leads.filter((l) => ["sourced", "enriched", "verified", "qualified"].includes(l.stage)).length > 250) {
    agent(ctx, id).currentTask = "Vault lleno: esperando a outreach";
    return;
  }
  // En modo real no se martillea la fuente: una consulta cada `leadFetchEveryMinutes`.
  if (ctx.mode === "live" && !waited(ctx, { tick: null, at: ctx.d.counters.lastLeadFetchAt }, 0,
    ctx.d.policy.timing.leadFetchEveryMinutes / 60) && ctx.d.counters.lastLeadFetchAt) return;
  const source = ctx.rng.pick(sources);
  try {
    ctx.d.counters.lastLeadFetchAt = ctx.now;
    const camp = ctx.d.campaign;
    const sector = camp ? sectorOf(camp, source.id) : undefined;
    const r = await ctx.connectors.leadSource.fetch(source.id, cap(ctx, id) * 2, camp && sector ? {
      id: camp.id, sector: sector.label, queries: sector.queries,
      places: camp.municipalities.map((m) => ({ municipio: m, provincia: camp.provinceOf?.[m] ?? camp.region })),
    } : undefined);
    charge(ctx, id, r);
    let created = 0;
    const domains = new Set(ctx.d.leads.map((l) => domainOf(l)).filter(Boolean));
    for (const raw of r.leads) {
      if (!raw || typeof raw.company !== "string" || !raw.company.trim()) continue; // dato de fuente inválido
      const dom = raw.email ? raw.email.split("@")[1]?.toLowerCase() : raw.website?.replace(/^https?:\/\//, "").split("/")[0];
      if (dom && domains.has(dom)) continue; // duplicado
      if (dom) domains.add(dom);
      track(ctx.d, "leads", 1, ctx.now);
      // Demostración con campaña: empresas del sector de la fuente y de los municipios de la campaña
      const c = campaignize(ctx, { company: raw.company, sector: raw.sector, city: raw.city, domain: dom ?? "" }, source.id);
      // Si la demostración renombró la empresa, su email y su web siguen al nombre nuevo
      const renamed = !!dom && c.domain !== dom;
      if (renamed) domains.add(c.domain);
      const email = renamed && raw.email ? `${raw.email.split("@")[0]}@${c.domain}` : raw.email ?? null;
      const website = renamed && raw.website ? `https://${c.domain}` : raw.website ?? null;
      ctx.d.leads.push({
        id: uid("lead"), company: c.company, contact: raw.contact ?? "", email, phone: raw.phone ?? null,
        sector: c.sector, city: c.city, employees: raw.employees ?? 0, channel: "email", stage: "sourced", score: 0,
        source: source.id, variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null, lockedBy: null, lockUntilTick: null,
        history: [{ at: ctx.now, agentId: id, action: "captado", detail: source.name }],
        metadata: { website }, createdAt: ctx.now, updatedAt: ctx.now,
      });
      created++;
    }
    source.leads += created;
    agent(ctx, id).metrics.kpiValue += created;
    if (created) did(ctx, id, `${created} empresas captadas de ${source.name}`, created);
  } catch (e) { fail(ctx, id, e); }
};

const enricher: Behavior = async (ctx, id) => {
  for (const lead of queue(ctx, id, (l) => l.stage === "sourced", cap(ctx, id))) {
    try {
      const r = await ctx.connectors.enrichment.enrich(lead);
      charge(ctx, id, r);
      if (r.contact) lead.contact = r.contact;
      lead.email = r.email ?? lead.email;
      lead.phone = r.phone ?? lead.phone;
      if (r.employees) lead.employees = r.employees;
      moveLead(ctx, lead, "enriched", id, r.found ? "datos completados" : "sin datos extra");
      did(ctx, id, `Enriqueciendo ${lead.company}`);
      agent(ctx, id).metrics.kpiValue++;
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
};

const verifier: Behavior = async (ctx, id) => {
  let ok = 0, total = 0;
  for (const lead of queue(ctx, id, (l) => l.stage === "enriched", cap(ctx, id))) {
    total++;
    const dom = lead.email?.split("@")[1]?.toLowerCase();
    if (lead.email && (!EMAIL_RE.test(lead.email) || (dom && PERSONAL.has(dom)))) lead.email = null;
    if (isSuppressed(ctx.d, lead)) moveLead(ctx, lead, "disqualified", id, "en lista de bajas");
    else if (!lead.email && !lead.phone) moveLead(ctx, lead, "disqualified", id, "sin canal de contacto válido");
    else { lead.channel = lead.email ? "email" : "phone"; moveLead(ctx, lead, "verified", id); ok++; }
    release(lead);
  }
  if (total) {
    did(ctx, id, `Verificando ${total} contactos`, total);
    agent(ctx, id).metrics.kpiValue = Math.round((ok / total) * 100);
  }
};

const archivist: Behavior = async (ctx, id) => {
  const priority = ctx.d.brain.find((b) => b.title === "Segmentos prioritarios" && b.active)?.tags ?? [];
  const icp = ["clínica", "despacho", "gestoría", "inmobiliaria", "academia", "fisioterapia", "veterinaria"];
  for (const lead of queue(ctx, id, (l) => l.stage === "verified", cap(ctx, id))) {
    const e = lead.employees;
    let score = 40 + (e >= 5 && e <= 50 ? 22 : e > 50 ? 12 : 4);
    if (priority.includes(lead.sector)) score += 20;
    else if (icp.some((k) => lead.sector.includes(k))) score += 12;
    if (lead.phone) score += 6;
    if (lead.email) score += 6;
    if (lead.source === "referidos") score += 15; // un referido llega con confianza prestada
    score += ctx.rng.int(-8, 8);
    // Lo aprendido de los resultados reales se mezcla con el encaje ideal (solo cuando hay muestra)
    const mix = blendScore(Math.max(0, Math.min(100, score)), ctx.d.learning, lead);
    lead.score = Math.max(0, Math.min(100, mix.score));
    if (mix.learned !== null) lead.metadata.learnedScore = mix.learned;
    if (lead.metadata.inbound) {
      // Ya pidió la auditoría: no se le hace outreach en frío, pasa directo a agendar
      lead.score = Math.max(lead.score, 60);
      moveLead(ctx, lead, "qualified", id, `score ${lead.score} · inbound`);
      countFunnel(ctx.d, lead, "contacted");
      lead.metadata.positive = true;
      lead.metadata.replied = true;
      // Modo «llamas tú»: quien pide la auditoría ya es un interesado listo
      if (ctx.d.policy.handoff?.enabled) { lead.metadata.readyForHandoff = true; lead.metadata.intentReason = "Pidió la auditoría gratuita por el formulario"; }
      else { lead.metadata.readyToBook = true; markInterested(ctx.d, lead, ctx.now); }
      lead.metadata.repliedTick = ctx.tick;
      lead.metadata.repliedAt = ctx.now;
      moveLead(ctx, lead, "replied", id, "solicitó la auditoría gratuita");
      agent(ctx, id).metrics.kpiValue++;
      did(ctx, id, `Inbound listo para agendar: ${lead.company}`);
      release(lead);
      continue;
    }
    moveLead(ctx, lead, lead.score >= 50 ? "qualified" : "disqualified", id, `score ${lead.score}`);
    if (lead.score >= 50) agent(ctx, id).metrics.kpiValue++;
    did(ctx, id, `Archivando ${lead.company} (score ${lead.score})`);
    release(lead);
  }
};

// =============================================================== OUTREACH

function runningExperiment(ctx: TickCtx): Experiment | undefined {
  return ctx.d.experiments.find((e) => e.status === "running" && e.channel === "email");
}
function activeVariants(ctx: TickCtx): Variant[] {
  const run = runningExperiment(ctx);
  if (run) return run.variants;
  const last = [...ctx.d.experiments].reverse().find((e) => e.winnerId);
  const w = last?.variants.find((v) => v.id === last.winnerId);
  return w ? [w] : [];
}

async function draftVariant(ctx: TickCtx, id: string, label: string, avoidAngle?: string): Promise<Variant> {
  const a = agent(ctx, id);
  const r = await ctx.connectors.llm.complete({
    system: `${a.systemPrompt}\nReglas propias: ${a.baseRules.join("; ")}\n\n${contextFor(ctx.d, id)}`,
    prompt: ctx.d.campaign
      ? `Escribe una variante (${label}) del ASUNTO del primer email de la campaña «${ctx.d.campaign.name}» (${ctx.d.campaign.offer.name}: ${ctx.d.campaign.offer.promise}). ` +
        `El asunto debe ser corto, personal y puede usar {{empresa}} o {{ciudad}}; el cuerpo ya está escrito.${avoidAngle ? ` Usa un ángulo distinto de "${avoidAngle}".` : ""}`
      : `Escribe una variante (${label}) de primer email B2B para pymes españolas.${avoidAngle ? ` Usa un ángulo distinto de "${avoidAngle}".` : ""}`,
    schema: VariantDraft, schemaName: "VariantDraft", effort: "low", maxTokens: 1500,
  });
  charge(ctx, id, r);
  return {
    id: uid("var"), label, subject: r.output.subject, angle: r.output.angle, sent: 0, replies: 0, bounces: 0,
    // Respuesta real en frío B2B: 1,5%–6% (se multiplica por la afinidad del sector)
    simTrueReplyRate: Math.round((0.015 + ctx.rng.next() * 0.045) * 1000) / 1000,
  };
}

const copywriter: Behavior = async (ctx, id) => {
  if (runningExperiment(ctx)) {
    if (ctx.tick % 6 === 0) did(ctx, id, "Puliendo plantillas del experimento en curso", 0);
    return;
  }
  // Siempre hay un experimento en marcha: al cerrarse uno, la ganadora pasa a "Campeona" contra una retadora nueva.
  try {
    const last = [...ctx.d.experiments].reverse().find((e) => e.winnerId);
    const champion = last?.variants.find((v) => v.id === last.winnerId);
    const challenger = await draftVariant(ctx, id, champion ? "Retadora" : "B", champion?.angle);
    const variants = champion
      ? [{ ...champion, id: uid("var"), label: "Campeona", sent: 0, replies: 0, bounces: 0 }, challenger]
      : [await draftVariant(ctx, id, "A"), challenger];
    const exp: Experiment = {
      id: uid("exp"), name: `Test ${ctx.d.experiments.length + 1}: ${variants.map((v) => v.angle).join(" vs ")}`,
      channel: "email", status: "running", variants, winnerId: null, startedTick: ctx.tick,
    };
    ctx.d.experiments.push(exp);
    agent(ctx, id).metrics.kpiValue += variants.length;
    did(ctx, id, `Nuevo experimento: ${exp.name}`, variants.length);
    emit(ctx, { agentId: id, type: "task", message: `Experimento creado: ${exp.name}`, payload: { experimentId: exp.id } });
  } catch (e) { fail(ctx, id, e); }
};

function findVariant(ctx: TickCtx, id: string): Variant | undefined {
  for (const e of ctx.d.experiments) {
    const v = e.variants.find((x) => x.id === id);
    if (v) return v;
  }
  return undefined;
}

function render(template: string, lead: Lead): string {
  return template.replaceAll("{{contacto}}", lead.contact || "").replaceAll("{{empresa}}", lead.company)
    .replaceAll("{{sector}}", lead.sector).replaceAll("{{ciudad}}", lead.city).replace(/ ,/g, ",");
}

const BODY = "Buenos días {{contacto}},\n\nAyudamos a negocios de {{sector}} en {{ciudad}} a no perder llamadas ni citas.\n\n¿Le encaja una llamada de 15 minutos esta semana?";

const sequencer: Behavior = async (ctx, id) => {
  const p = ctx.d.policy;
  let budget = Math.min(cap(ctx, id), p.dailySendCap - ctx.d.counters.sentToday);
  if (budget <= 0) { agent(ctx, id).currentTask = "Cuota diaria alcanzada"; return; }

  // La reactivación de la base de datos es el lead más barato: se le reserva un hueco por ciclo
  // (no depende de que haya un experimento A/B en marcha: usa su propio mensaje)
  budget -= await reactivate(ctx, id, Math.min(1, budget));
  const variants = activeVariants(ctx);
  if (!variants.length) { agent(ctx, id).currentTask = "Esperando variantes del Copywriter"; return; }
  holdWithoutLegalBasis(ctx, id);
  const firsts = queue(ctx, id, (l) => l.stage === "qualified" && l.channel === "email" && !!l.email && !l.metadata.legalHold, budget);
  budget -= firsts.length;
  const steps = ctx.d.campaign?.steps;
  const maxTouches = steps ? Math.min(3, steps.length) : 3;
  // Espera entre pasos: la de la secuencia de la campaña (días) o la de la política
  const waitHours = (l: Lead) => (steps?.[l.touches] ? steps[l.touches]!.waitDays * 24 : p.timing.followupAfterHours);
  const followups = budget > 0 ? queue(ctx, id, (l) => l.stage === "contacted" && l.touches < maxTouches && !l.metadata.simReplyAt && !l.metadata.reactivated
    && l.lastTouchTick !== null && waited(ctx, { tick: l.lastTouchTick, at: l.lastTouchAt }, 8, waitHours(l)), budget) : [];

  // Secuencia agotada sin respuesta: también es un resultado (negativo) para la puntuación que aprende
  for (const l of ctx.d.leads) {
    if (l.stage === "contacted" && l.touches >= maxTouches && !l.metadata.learned && !l.metadata.simReplyAt && l.lastTouchTick !== null
      && waited(ctx, { tick: l.lastTouchTick, at: l.lastTouchAt }, 8, waitHours(l))) learnOutcome(ctx, l, 0);
  }

  for (const lead of [...firsts, ...followups]) {
    try {
      if (isSuppressed(ctx.d, lead)) { moveLead(ctx, lead, "unsubscribed", id, "en lista de bajas"); continue; }
      const isFollow = lead.touches > 0;
      // Un seguimiento mantiene la variante con la que se abrió la conversación (si no, el A/B se contamina).
      const original = lead.variantId ? findVariant(ctx, lead.variantId) : undefined;
      // Bandido (Thompson): cada primer envío va a la variante que gana en una muestra de su tasa de respuesta
      // Con la red: lo que responde en otras empresas del sector sirve de punto de partida (prior)
      const variant = isFollow && original ? original : thompsonPick(variants, ctx.rng, (v) => networkPrior(ctx.d, v.angle, lead.sector));
      const source = ctx.d.sources.find((s) => s.id === lead.source);
      const camp = ctx.d.campaign;
      // Con campaña: el asunto del primer email es el de la variante A/B y el cuerpo, el del paso de la secuencia
      const msg = camp ? campaignEmail(camp, lead.touches, lead, isFollow ? undefined : variant.subject)
        : { subject: isFollow ? `Re: ${variant.subject}` : variant.subject, body: render(BODY, lead) };
      const r = await ctx.connectors.email.send({
        leadId: lead.id, to: lead.email!, variantId: variant.id, subject: msg.subject, body: msg.body,
      }, { rng: ctx.rng, variantReplyRate: variant.simTrueReplyRate * (isFollow ? 0.5 : 1) * (lead.source === "referidos" ? 3 : 1)
          * (1 + Math.min(0.3, socialProof(ctx, lead.sector).sector * 0.05)), sourceQuality: source?.quality ?? 0.9,
        sectorAffinity: affinity(lead.sector) });
      charge(ctx, id, r);
      ctx.d.counters.sentToday++;
      track(ctx.d, "sends", 1, ctx.now);
      if (source) source.sent++;
      if (!isFollow) lead.variantId = variant.id;
      if (r.status === "bounced") {
        variant.bounces++;
        if (source) source.bounces++;
        suppress(ctx, lead.email);
        emit(ctx, { agentId: id, type: "email_bounced", message: `Rebote: ${lead.email}`, payload: { leadId: lead.id, sourceId: lead.source } });
        moveLead(ctx, lead, "disqualified", id, "email rebotado");
        continue;
      }
      if (!isFollow) variant.sent++;
      lead.touches++;
      lead.lastTouchTick = ctx.tick;
      lead.lastTouchAt = ctx.now;
      emit(ctx, { agentId: id, type: "email_sent", message: `${isFollow ? "Seguimiento" : "Email"} a ${lead.company} (${variant.label})`,
        payload: { leadId: lead.id, variantId: variant.id, followup: isFollow }, costUsd: r.costUsd });
      if (!isFollow) moveLead(ctx, lead, "contacted", id, variant.label);
      const sim = r.simulated;
      if (sim?.spamComplaint) {
        suppress(ctx, lead.email);
        emit(ctx, { agentId: id, type: "spam_complaint", message: `Queja de spam: ${lead.company}`, payload: { leadId: lead.id } });
        moveLead(ctx, lead, "unsubscribed", id, "queja de spam");
      } else if (sim?.unsubscribe) {
        suppress(ctx, lead.email);
        moveLead(ctx, lead, "unsubscribed", id, "baja solicitada");
      } else if (sim?.replyInTicks) {
        lead.metadata.simReplyAt = ctx.tick + sim.replyInTicks;
      }
      did(ctx, id, `Enviando a ${lead.company}`);
      agent(ctx, id).metrics.kpiValue++;
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
  budget -= followups.length;
  if (budget > 0) await reactivate(ctx, id, budget);
};

/**
 * Reactivación de la base de datos: leads perdidos "en blando" (no concretaron, no se presentaron,
 * no cerraron) reciben UN mensaje con una oferta nueva pasado un tiempo. Nunca a quien dijo que no,
 * pidió la baja o está suprimido. Usa la cuota sobrante del día.
 */
/**
 * Modo real: antes del primer email, cada lead pasa por las reglas legales de su país. Si no hay base legal
 * se queda retenido (no se le escribe) con el motivo; al autorizar el país en Ajustes se libera.
 */
function holdWithoutLegalBasis(ctx: TickCtx, id: string): void {
  if (ctx.mode !== "live") return;
  let held = 0;
  let reason = "";
  for (const l of ctx.d.leads) {
    if (l.stage !== "qualified" || l.channel !== "email" || !l.email || l.metadata.legalHold || l.handoff) continue;
    const b = emailBasis(ctx.d, l);
    if (b.ok) continue;
    l.metadata.legalHold = b.reason;
    l.history.push({ at: ctx.now, agentId: id, action: "retenido", detail: b.reason });
    held++;
    reason = b.reason;
  }
  if (held) emit(ctx, { agentId: id, type: "anomaly", message: `${held} lead(s) retenidos sin email: ${reason}` });
}

async function reactivate(ctx: TickCtx, id: string, budget: number): Promise<number> {
  if (budget <= 0) return 0;
  let sent = 0;
  const days = ctx.d.policy.timing.reactivateAfterDays;
  const list = queue(ctx, id, (l) => l.stage === "lost" && l.metadata.softLost === true && !l.metadata.reactivated && !!l.email
    && (ctx.mode !== "live" || emailBasis(ctx.d, l).ok)
    && waited(ctx, { tick: l.metadata.lostTick as number | undefined, at: l.metadata.lostAt as string | undefined }, 120, days * 24), budget);
  for (const lead of list) {
    try {
      if (isSuppressed(ctx.d, lead)) { lead.metadata.reactivated = true; continue; }
      const body = `Hola ${lead.contact || ""}, hace un tiempo hablamos sobre las llamadas que pierde ${lead.company}. ` +
        `Ahora tenemos ${OFFERS.downsell.name.toLowerCase()} y una auditoría gratuita de 15 minutos. ¿Le interesa retomarlo?`;
      const r = await ctx.connectors.email.send({ leadId: lead.id, to: lead.email!, subject: `${lead.company}: ¿lo retomamos?`, body, variantId: null },
        { rng: ctx.rng, variantReplyRate: 0.07, sourceQuality: 0.98, sectorAffinity: affinity(lead.sector) });
      charge(ctx, id, r);
      ctx.d.counters.sentToday++;
      track(ctx.d, "sends", 1, ctx.now);
      sent++;
      lead.metadata.reactivated = true;
      if (r.status === "bounced") { suppress(ctx, lead.email); emit(ctx, { agentId: id, type: "email_bounced", message: `Rebote: ${lead.email}`, payload: { leadId: lead.id, sourceId: lead.source } }); continue; }
      ctx.d.counters.money.reactivated += 1;
      // Vida nueva en el embudo: se limpian las marcas de la conversación anterior (si no, nadie lo atendería al responder)
      for (const k of Object.keys(lead.metadata)) if (!KEEP_ON_REACTIVATION.has(k) && !k.startsWith("f_")) delete lead.metadata[k];
      lead.touches++;
      lead.lastTouchTick = ctx.tick;
      lead.lastTouchAt = ctx.now;
      lead.metadata.downsell = true; // se le ofrece la versión de entrada
      emit(ctx, { agentId: id, type: "email_sent", message: `Reactivación: ${lead.company}`, payload: { leadId: lead.id, reactivation: true, followup: true }, costUsd: r.costUsd });
      moveLead(ctx, lead, "contacted", id, "reactivación de la base de datos");
      if (r.simulated?.replyInTicks) lead.metadata.simReplyAt = ctx.tick + r.simulated.replyInTicks;
      did(ctx, id, `Reactivando a ${lead.company}`);
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
  return sent;
}

/** Llegada de respuestas (simuladas o reales vía webhook) -> etapa "replied". */
export function processReplies(ctx: TickCtx): void {
  for (const lead of ctx.d.leads) {
    const at = lead.metadata.simReplyAt;
    if (typeof at !== "number" || at > ctx.tick || lead.stage !== "contacted") continue;
    delete lead.metadata.simReplyAt;
    registerReply(ctx, lead, ctx.rng.chance(0.55));
  }
}

export function registerReply(ctx: TickCtx, lead: Lead, positive: boolean, text?: string): void {
  if (text) lead.metadata.replyText = text.slice(0, 5000);
  const exp = ctx.d.experiments.find((e) => e.variants.some((v) => v.id === lead.variantId));
  const v = exp?.variants.find((x) => x.id === lead.variantId);
  if (v) v.replies++;
  lead.metadata.replied = true;
  lead.metadata.positive = positive;
  learnOutcome(ctx, lead, positive ? 1 : 0);
  if (positive && !ctx.d.policy.handoff?.enabled) markInterested(ctx.d, lead, ctx.now);
  if (positive) { lead.metadata.repliedTick = ctx.tick; lead.metadata.repliedAt = ctx.now; }
  emit(ctx, { agentId: "sequencer", type: "reply", message: `Respuesta de ${lead.company} (${positive ? "interesado" : "no interesado"})`,
    payload: { leadId: lead.id, variantId: lead.variantId, positive } });
  // Modo «llamas tú»: toda respuesta pasa por el Analista de interés, que decide el siguiente paso
  if (ctx.d.policy.handoff?.enabled) {
    lead.metadata.needsIntent = true;
    moveLead(ctx, lead, "replied", "sequencer", "respuesta recibida: la analiza el Analista de interés");
    return;
  }
  moveLead(ctx, lead, positive ? "replied" : "lost", "sequencer", positive ? "respuesta positiva" : "respuesta negativa");
}

const messenger: Behavior = async (ctx, id) => {
  for (const lead of queue(ctx, id, (l) => l.stage === "replied" && !!l.phone && !l.metadata.whatsapp, cap(ctx, id))) {
    try {
      const r = await ctx.connectors.whatsapp.send({ leadId: lead.id, to: lead.phone!, variantId: null,
        body: `Hola ${lead.contact || ""}, gracias por responder. ¿Qué día le viene mejor para hablar 15 minutos?` },
      { rng: ctx.rng, variantReplyRate: 0.35, sourceQuality: 1, sectorAffinity: affinity(lead.sector) });
      charge(ctx, id, r);
      lead.metadata.whatsapp = true;
      markSpeed(ctx, lead);
      // Si contesta por WhatsApp, la Agenda puede proponer hueco directamente.
      if (r.simulated?.replyInTicks) lead.metadata.readyToBook = true;
      lead.history.push({ at: ctx.now, agentId: id, action: "whatsapp", detail: "conversación abierta (consentimiento por respuesta)" });
      did(ctx, id, `WhatsApp a ${lead.company}`);
      agent(ctx, id).metrics.kpiValue++;
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
};

/** Tasa de rebote/spam en los últimos N envíos (ventana deslizante sobre eventos). */
export function channelHealth(ctx: Pick<TickCtx, "d">, window = 120) {
  let sent = 0, bounces = 0, spam = 0;
  const from = ctx.d.counters.healthResetTick ?? 0;
  for (let i = ctx.d.events.length - 1; i >= 0 && sent < window; i--) {
    const e = ctx.d.events[i]!;
    if (e.tick <= from) break; // tras reanudar el canal, la salud se mide desde cero
    if (e.type === "email_sent" && !e.payload?.followup) sent++;
    else if (e.type === "email_bounced") { bounces++; sent++; }
    else if (e.type === "spam_complaint") spam++;
  }
  return { sent, bounceRatePct: sent ? (bounces / sent) * 100 : 0, spamRatePct: sent ? (spam / sent) * 100 : 0 };
}

const deliverability: Behavior = async (ctx, id) => {
  const h = channelHealth(ctx);
  agent(ctx, id).metrics.kpiValue = Math.round(h.bounceRatePct * 10) / 10;
  const p = ctx.d.policy;
  const seq = agent(ctx, "sequencer");
  // Muestra mínima: 80 envíos y al menos 4 incidencias, para no frenar el canal por ruido estadístico.
  const incidents = Math.round((h.bounceRatePct / 100) * h.sent) + Math.round((h.spamRatePct / 100) * h.sent);
  if (h.sent >= 80 && incidents >= 4 && (h.bounceRatePct > p.thresholds.bounceRatePct || h.spamRatePct > p.thresholds.spamRatePct) && !seq.pausedBy) {
    const why = h.bounceRatePct > p.thresholds.bounceRatePct
      ? `rebote ${h.bounceRatePct.toFixed(1)}% > ${p.thresholds.bounceRatePct}%` : `spam ${h.spamRatePct.toFixed(2)}% > ${p.thresholds.spamRatePct}%`;
    emit(ctx, { agentId: id, type: "anomaly", message: `Canal email degradado: ${why}`, payload: { ...h } });
    // Fuente culpable: la de peor tasa de rebote con muestra suficiente
    const worst = ctx.d.sources.filter((s) => s.active && s.sent >= 15).sort((a, b) => b.bounces / b.sent - a.bounces / a.sent)[0];
    if (p.autoPauseDegradedChannels) {
      seq.pausedBy = "autonomy";
      seq.pausedReason = `Entregabilidad: ${why}`;
      if (worst && worst.bounces / worst.sent > (p.thresholds.bounceRatePct / 100) * 2) {
        worst.active = false;
        emit(ctx, { agentId: id, type: "task", message: `Fuente desactivada por rebotes: ${worst.name}`, payload: { sourceId: worst.id } });
      }
    }
    createDecision(ctx, {
      agentId: id, kind: "decide", risk: "medium", dedupeKey: "email-health",
      title: `Email ${p.autoPauseDegradedChannels ? "pausado" : "degradado"}: ${why}`,
      context: `Últimos ${h.sent} envíos: rebote ${h.bounceRatePct.toFixed(1)}%, spam ${h.spamRatePct.toFixed(2)}%.` +
        (worst ? ` Fuente con peor calidad: ${worst.name} (${worst.bounces}/${worst.sent} rebotes)` +
          `${!worst.active ? ", ya desactivada" : ""}.` : ""),
      options: [
        { id: "resume50", label: "Reanudar al 50%", description: "Reanudar con la mitad de volumen tras limpiar la fuente", recommended: true,
          action: { type: "resume_agent", agentId: "sequencer", volumePct: 50 } },
        { id: "resume", label: "Reanudar al 100%", description: "Reanudar con volumen completo", action: { type: "resume_agent", agentId: "sequencer" } },
        { id: "keep", label: "Mantener pausado", description: "Revisar dominio y listas antes de seguir", action: { type: "keep_paused", agentId: "sequencer" } },
      ],
    });
    did(ctx, id, `Frenando email: ${why}`);
  } else if (ctx.tick % 5 === 0) {
    did(ctx, id, `Salud del canal OK (rebote ${h.bounceRatePct.toFixed(1)}%)`, 0);
  }
};

/** Test z de dos proporciones (una cola). */
export function zTest(a: Variant, b: Variant): number {
  if (!a.sent || !b.sent) return 0;
  const p1 = a.replies / a.sent, p2 = b.replies / b.sent;
  const p = (a.replies + b.replies) / (a.sent + b.sent);
  const se = Math.sqrt(p * (1 - p) * (1 / a.sent + 1 / b.sent));
  return se === 0 ? 0 : (p1 - p2) / se;
}

const abTester: Behavior = async (ctx, id) => {
  const exp = runningExperiment(ctx);
  agent(ctx, id).metrics.kpiValue = ctx.d.experiments.length;
  if (!exp || exp.variants.length < 2) return;
  // Con Thompson el reparto es desigual: la muestra mínima se mide en envíos totales del experimento.
  const total = exp.variants.reduce((n, v) => n + v.sent, 0);
  const min = Math.max(ctx.d.policy.thresholds.minSampleForAB * exp.variants.length, exp.reviewAfterSent ?? 0);
  if (total < min) {
    if (ctx.tick % 4 === 0) did(ctx, id, `Midiendo ${exp.name}: ${total}/${min} envíos`, 0);
    return;
  }
  // Probabilidad de que cada variante sea la mejor (posteriores Beta). Generador propio y reproducible:
  // la misma muestra da la misma decisión y no altera la simulación.
  const seed = [...`${exp.id}:${total}`].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7);
  const probs = probBest(exp.variants, createRng(seed));
  const order = exp.variants.map((v, i) => ({ v, p: probs[i]! })).sort((x, y) => y.p - x.p);
  const a = order[0]!.v, b = order[1]!.v, pBest = order[0]!.p;
  const z = zTest(a, b);
  const rate = (v: Variant) => `${((v.replies / Math.max(1, v.sent)) * 100).toFixed(1)}%`;
  const pct = `${Math.round(pBest * 100)}%`;
  const significant = pBest >= 0.95 && a.sent >= 20;
  const exhausted = total >= min * 3;
  if (!significant && !exhausted) { did(ctx, id, `Sin ganador claro aún (${a.label}: ${pct} de ser la mejor)`, 0); return; }

  agent(ctx, id).learningUntilTick = ctx.tick + 3;
  if (significant && ctx.d.policy.autoRotateWinners) {
    exp.status = "decided";
    exp.winnerId = a.id;
    upsertByTitle(ctx.d, { category: "learning", priority: 3, title: `Ganadora ${exp.name}`,
      content: `"${a.subject}" (ángulo ${a.angle}) responde ${rate(a)} vs ${rate(b)}: ${pct} de probabilidad de ser la mejor (z=${z.toFixed(2)}).`, tags: ["ab", "email"] }, id, ctx.now);
    emit(ctx, { agentId: id, type: "learning", message: `Variante ganadora rotada automáticamente: ${a.label} (${rate(a)})` });
    did(ctx, id, `Rotando ganadora ${a.label}`);
    return;
  }
  createDecision(ctx, {
    agentId: id, kind: "pick", risk: "low", dedupeKey: `ab-${exp.id}`,
    title: `Elegir variante: ${exp.name}`,
    context: `${a.label} "${a.subject}": ${a.replies}/${a.sent} (${rate(a)}) · ${b.label} "${b.subject}": ${b.replies}/${b.sent} (${rate(b)}). ` +
      `${a.label} tiene un ${pct} de probabilidad de ser la mejor ${significant ? "(decisión con un 95% de confianza)" : "(sin ganador claro; muestra agotada)"}.`,
    options: [
      { id: a.id, label: `${a.label} (${rate(a)})`, description: a.subject, recommended: true,
        action: { type: "select_variant", experimentId: exp.id, variantId: a.id } },
      { id: b.id, label: `${b.label} (${rate(b)})`, description: b.subject, action: { type: "select_variant", experimentId: exp.id, variantId: b.id } },
      ...(!significant ? [] : [{ id: "extend", label: "Ampliar muestra", description: "Seguir midiendo",
        action: { type: "extend_experiment" as const, experimentId: exp.id } }]),
    ],
  });
  did(ctx, id, `Proponiendo ganador de ${exp.name}`);
};

// =============================================================== CALLING

export function businessHours(ctx: Pick<TickCtx, "mode" | "now">): boolean {
  if (ctx.mode === "simulation") return true; // el tiempo simulado no sigue el reloj real
  const now = new Date(ctx.now); // reloj del tick (inyectable en tests), no el del sistema
  const h = Number(new Intl.DateTimeFormat("es-ES", { hour: "numeric", hour12: false, timeZone: "Europe/Madrid" }).format(now));
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "Europe/Madrid" }).format(now);
  return h >= 9 && h < 19 && !["Sat", "Sun"].includes(day);
}

const caller: Behavior = async (ctx, id) => {
  if (!businessHours(ctx)) { agent(ctx, id).currentTask = "Fuera de horario de llamadas"; return; }
  const t = ctx.d.policy.timing;
  const callable = (l: Lead) => !!l.phone && !l.metadata.readyToBook && !l.metadata.objection && Number(l.metadata.callAttempts ?? 0) < 3
    && !l.metadata.callQueued && waited(ctx, { tick: l.metadata.lastCallTick as number | undefined, at: l.metadata.lastCallAt as string | undefined }, 3, t.callRetryAfterHours);
  // Speed to lead: primero quien acaba de responder; después, los leads fríos de teléfono
  const hot = queue(ctx, id, (l) => l.stage === "replied" && callable(l), cap(ctx, id));
  // En real, la voz de IA no llama en frío: solo a quien ya tiene relación (respondió, pidió o consintió)
  const cold = queue(ctx, id, (l) => l.stage === "qualified" && l.channel === "phone" && l.score >= 70 && callable(l)
    && (ctx.mode !== "live" || voiceBasis(l).ok), cap(ctx, id) - hot.length);
  const targets = [...hot, ...cold];
  for (const lead of targets) {
    try {
      // Ley de IA de la UE (art. 50): quien recibe la llamada debe saber desde el principio que habla con una IA
      const scripts = `${AI_DISCLOSURE}\n\n${contextFor(ctx.d, id)}`;
      const r = await ctx.connectors.voice.call(lead, scripts, { rng: ctx.rng, variantReplyRate: 0, sourceQuality: 1, sectorAffinity: affinity(lead.sector) });
      track(ctx.d, "calls", 1, ctx.now);
      charge(ctx, id, r);
      if (lead.stage === "replied") markSpeed(ctx, lead);
      lead.metadata.callAttempts = Number(lead.metadata.callAttempts ?? 0) + 1;
      lead.metadata.lastCallTick = ctx.tick;
      lead.metadata.lastCallAt = ctx.now;
      emit(ctx, { agentId: id, type: "call", message: `Llamada a ${lead.company}: ${r.outcome}${r.objection ? ` («${r.objection}»)` : ""}`,
        payload: { leadId: lead.id, outcome: r.outcome, durationSec: r.durationSec }, costUsd: r.costUsd });
      applyCallOutcome(ctx, lead, r.outcome, r.objection);
      did(ctx, id, `Llamando a ${lead.company}`);
      agent(ctx, id).metrics.kpiValue++;
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
};

export function applyCallOutcome(ctx: TickCtx, lead: Lead, outcome: string, objection?: string): void {
  // Una llamada es un contacto (aunque no pase por la etapa "contacted" del email)
  countFunnel(ctx.d, lead, "contacted");
  if (outcome === "queued") { lead.metadata.callQueued = true; return; }
  delete lead.metadata.callQueued;
  if (outcome === "interested") { lead.metadata.readyToBook = true; markInterested(ctx.d, lead, ctx.now); }
  else if (outcome === "objection") lead.metadata.objection = objection ?? "Objeción sin detalle";
  else if (outcome === "not_interested") moveLead(ctx, lead, "lost", "caller", "no interesado en llamada");
  else if (outcome === "do_not_call") { suppress(ctx, lead.phone); suppress(ctx, lead.email); moveLead(ctx, lead, "unsubscribed", "caller", "pidió no ser llamado"); }
  if (lead.stage === "qualified" && (outcome === "interested" || outcome === "objection")) moveLead(ctx, lead, "replied", "caller", "conversación telefónica");
}

const objectionHandler: Behavior = async (ctx, id) => {
  for (const lead of queue(ctx, id, (l) => typeof l.metadata.objection === "string" && !l.metadata.objectionDecision && l.stage === "replied", cap(ctx, id))) {
    const objection = String(lead.metadata.objection);
    const script = findScript(ctx.d, id, objection);
    if (script) {
      const won = ctx.rng.chance(0.55);
      delete lead.metadata.objection;
      lead.history.push({ at: ctx.now, agentId: id, action: "objeción", detail: `«${objection}» → script "${script.title}"` });
      let downsold = false;
      if (won) lead.metadata.readyToBook = true;
      else if (isPriceObjection(objection) && !lead.metadata.downsell && ctx.rng.chance(0.5)) {
        // Downsell: en vez de perderlo por precio, se le ofrece la versión de entrada
        lead.metadata.downsell = true;
        lead.metadata.readyToBook = true;
        downsold = true;
      } else softLose(ctx, lead, id, `objeción no superada: ${objection}`);
      emit(ctx, { agentId: id, type: "task", message: `Objeción «${objection}» con script "${script.title}": ${won ? "superada" : downsold ? `downsell ofrecido (${OFFERS.downsell.name})` : "no superada"}` });
      did(ctx, id, `Rebatiendo «${objection}»`);
      if (won) agent(ctx, id).metrics.kpiValue++;
      release(lead);
      continue;
    }
    // Objeción nueva: propone respuesta con el LLM y la eleva como decisión (guardar como script)
    try {
      const a = agent(ctx, id);
      const r = await ctx.connectors.llm.complete({
        system: `${a.systemPrompt}\n\n${contextFor(ctx.d, id)}`, prompt: `Objeción nueva de un cliente (${lead.sector}): «${objection}». Propón una respuesta.`,
        schema: ObjectionResponse, schemaName: "ObjectionResponse", effort: "low", maxTokens: 800,
      });
      charge(ctx, id, r);
      const dec = createDecision(ctx, {
        agentId: id, kind: "objection", risk: "low", dedupeKey: `obj-${objection.toLowerCase().replace(/\W+/g, "-").slice(0, 40)}`,
        title: `Objeción nueva: «${objection}»`,
        context: `${lead.company} (${lead.sector}). Respuesta propuesta: "${r.output.response}"`,
        options: [
          { id: "save", label: "Usar y guardar como script", description: "Se añade al Shared Brain para todo el equipo", recommended: true,
            action: { type: "add_brain_entry", entry: { category: "script", title: `Objeción: «${objection}»`, content: r.output.response, priority: 3,
              scope: ["objection_handler", "caller", "closer"] } } },
          { id: "drop", label: "Descartar lead", description: "Marcar como perdido", action: { type: "noop" } },
        ],
      });
      lead.metadata.objectionDecision = dec.id; // si ya había una igual pendiente, se enlaza a esa
      did(ctx, id, `Objeción nueva escalada: «${objection}»`);
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
};

const scheduler: Behavior = async (ctx, id) => {
  // Candidatos: interesados (llamada/WhatsApp) o respuestas positivas por email sin teléfono
  // o cuyo teléfono no contesta tras 3 intentos (se agenda por email).
  const ready = queue(ctx, id, (l) => l.stage === "replied" && !l.metadata.objection && (l.metadata.readyToBook === true
    || (l.metadata.positive === true && !l.metadata.bookAttempted && (!l.phone || Number(l.metadata.callAttempts ?? 0) >= 3))), cap(ctx, id));
  for (const lead of ready) {
    try {
      if (lead.metadata.readyToBook !== true) {
        lead.metadata.bookAttempted = true;
        if (!ctx.rng.chance(0.4)) { softLose(ctx, lead, id, "no concreta reunión por email"); continue; }
        lead.metadata.readyToBook = true; // aceptó reunión: si no hay hueco, los reintentos siguen por esta vía
      }
      markSpeed(ctx, lead);
      // Depósito al agendar: filtra a los curiosos (algo menos de reservas) y casi elimina las ausencias
      const deposit = ctx.d.policy.growth.depositEur;
      if (deposit > 0 && !lead.metadata.depositPaid && !lead.metadata.depositAsked) {
        lead.metadata.depositAsked = true;
        if (ctx.mode === "simulation" && !ctx.rng.chance(0.85)) { softLose(ctx, lead, id, `no quiso dejar el depósito de ${deposit} €`); continue; }
      }
      const r = await ctx.connectors.calendar.book(lead);
      charge(ctx, id, r);
      if (!r.booked) {
        const fails = Number(lead.metadata.bookFails ?? 0) + 1;
        lead.metadata.bookFails = fails;
        if (fails >= 3) softLose(ctx, lead, id, "sin hueco tras 3 intentos");
        else lead.history.push({ at: ctx.now, agentId: id, action: "agenda", detail: `sin hueco, reintento ${fails}/3` });
        continue;
      }
      lead.metadata.meetingAt = r.slot;
      lead.metadata.meetingTick = ctx.tick;
      if (deposit > 0 && !lead.metadata.depositPaid) {
        lead.metadata.depositPaid = deposit; // se descuenta del alta si compra
        ctx.d.counters.money.deposits += deposit;
        ctx.d.counters.money.cash += deposit;
      }
      moveLead(ctx, lead, "meeting", id, r.slot ? new Date(r.slot).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : undefined);
      emit(ctx, { agentId: id, type: "meeting_booked", message: `Reunión agendada con ${lead.company}`, payload: { leadId: lead.id, slot: r.slot } });
      await ctx.connectors.crm.push("meeting_booked", lead).catch((e) => fail(ctx, id, e));
      did(ctx, id, `Agendando con ${lead.company}`);
      agent(ctx, id).metrics.kpiValue++;
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
  await remind(ctx, id);
};

/** Recordatorios de reunión (sube la asistencia): a mitad de camino en simulación; 24 h antes en modo real. */
async function remind(ctx: TickCtx, id: string): Promise<void> {
  const due = ctx.d.leads.filter((l) => l.stage === "meeting" && !l.metadata.reminded && (ctx.mode === "simulation"
    ? ctx.tick - Number(l.metadata.meetingTick ?? ctx.tick) >= 4
    : typeof l.metadata.meetingAt === "string" && Date.parse(l.metadata.meetingAt) - Date.parse(ctx.now) <= 24 * 3_600_000));
  for (const lead of due.slice(0, cap(ctx, id) * 2)) {
    if (!claim(ctx, lead, id)) continue;
    try {
      lead.metadata.reminded = true;
      if (ctx.mode === "live") {
        const via = lead.phone ? ctx.connectors.whatsapp : ctx.connectors.email;
        const to = lead.phone ?? lead.email;
        if (to) {
          const r = await via.send({ leadId: lead.id, to, variantId: null, subject: "Recordatorio de nuestra reunión",
            body: `Hola ${lead.contact || ""}, le recuerdo nuestra reunión: veremos cuántas llamadas pierde ${lead.company} y cómo recuperarlas. ¿Sigue bien la hora?` },
          { rng: ctx.rng, variantReplyRate: 0, sourceQuality: 1, sectorAffinity: 1 });
          charge(ctx, id, r);
        }
      }
      ctx.d.counters.money.reminders += 1;
      lead.history.push({ at: ctx.now, agentId: id, action: "recordatorio", detail: "recordatorio de reunión enviado" });
      did(ctx, id, `Recordatorio a ${lead.company}`);
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
}

const closer: Behavior = async (ctx, id) => {
  const t = ctx.d.policy.timing;
  const due = queue(ctx, id, (l) => l.stage === "meeting" && !l.metadata.offerDecision
    && waited(ctx, { tick: Number(l.metadata.meetingTick ?? ctx.tick), at: l.metadata.meetingAt as string | undefined }, 8, t.closeAfterMeetingHours),
  cap(ctx, id));
  let won = 0, closed = 0;
  for (const lead of due) {
    // ¿Se presentó? (en modo real lo informa el calendario por webhook; si no llega, se asume que sí)
    if (lead.metadata.showed === undefined) {
      const showP = lead.metadata.depositPaid ? 0.93 : lead.metadata.reminded ? 0.82 : 0.6;
      const showed = ctx.mode === "live" ? !lead.metadata.noShowReported : ctx.rng.chance(showP);
      lead.metadata.showed = showed;
      if (showed) countFunnel(ctx.d, lead, "showed");
      else {
        ctx.d.counters.money.noShows += 1;
        if (!lead.metadata.rebooked) {
          // No-show: se reagenda una vez en vez de perderlo
          lead.metadata.rebooked = true;
          for (const k of ["showed", "reminded", "meetingTick", "meetingAt", "bookAttempted", "bookFails", "noShowReported"]) delete lead.metadata[k];
          lead.metadata.readyToBook = true;
          moveLead(ctx, lead, "replied", id, "no se presentó: se reagenda");
        } else softLose(ctx, lead, id, "no se presentó dos veces");
        did(ctx, id, `No-show de ${lead.company}`);
        release(lead);
        continue;
      }
    }
    if (lead.score >= 90 && lead.employees >= 35 && !lead.metadata.offerAsked) {
      lead.metadata.offerAsked = true;
      const dec = createDecision(ctx, {
        agentId: id, kind: "approve", risk: "high", dedupeKey: `offer-${lead.id}`,
        title: `Aprobar descuento del 10% para ${lead.company}`,
        context: `Lead de alto valor (score ${lead.score}, ${lead.employees} empleados, ${lead.sector}). Tras la reunión pide condiciones para cerrar este mes.`,
        options: [
          { id: "yes", label: "Aprobar 10%", description: "Enviar propuesta con descuento", action: { type: "approve_lead_offer", leadId: lead.id, approved: true } },
          { id: "no", label: "Sin descuento", description: "Mantener tarifa estándar", recommended: true, action: { type: "approve_lead_offer", leadId: lead.id, approved: false } },
        ],
      });
      lead.metadata.offerDecision = dec.id;
      did(ctx, id, `Pidiendo aprobación de oferta para ${lead.company}`);
      release(lead);
      continue;
    }
    closed++;
    // Test de oferta: precio/garantía (solo en la oferta principal)
    const variant = lead.metadata.downsell ? null : pickOfferVariant(ctx.d);
    if (variant) variant.offered += 1;
    // Garantía, precio, downsell, referido y prueba social cambian la probabilidad de cierre
    const proof = socialProof(ctx, lead.sector);
    const p = 0.25 * affinity(lead.sector) * (lead.metadata.downsell ? 1.35 : 1) * (lead.source === "referidos" ? 1.6 : 1)
      * (variant?.guarantee ? 1.25 : 1) * (variant && variant.setup < OFFERS.core.setup ? 1.12 : 1) * (1 + Math.min(0.2, proof.total * 0.03));
    const ok = ctx.rng.chance(Math.min(0.85, p));
    if (ok) {
      const annual = ctx.d.policy.growth.annualOffer && !lead.metadata.downsell && ctx.rng.chance(0.25);
      closeDeal(ctx.d, lead, ctx.now, { variant, annual });
      moveLead(ctx, lead, "won", id, `${lead.deal!.offerName}: ${lead.deal!.setup} € + ${lead.deal!.monthly} €/mes`);
      emit(ctx, { agentId: id, type: "task", message: `Cliente ganado: ${lead.company} (${lead.deal!.offerName})`, payload: { leadId: lead.id, setup: lead.deal!.setup, monthly: lead.deal!.monthly } });
      // Upsell: quien ya confió es quien más compra
      if (!lead.metadata.downsell && ctx.rng.chance(lead.employees >= 15 ? 0.3 : 0.18) && addUpsell(ctx.d, lead)) {
        emit(ctx, { agentId: id, type: "task", message: `Upsell a ${lead.company}: ${OFFERS.upsell.name} (+${OFFERS.upsell.setup} €)`, payload: { leadId: lead.id } });
      }
      askReferral(ctx, id, lead);
    } else softLose(ctx, lead, id, "no cierra tras la reunión");
    await ctx.connectors.crm.push(ok ? "won" : "lost", lead).catch((e) => fail(ctx, id, e));
    if (ok) won++;
    did(ctx, id, `Cerrando ${lead.company}`);
    release(lead);
  }
  evaluateOfferTest(ctx, id);
  if (closed) {
    const all = ctx.d.leads.filter((l) => l.stage === "won" || (l.stage === "lost" && l.metadata.meetingTick !== undefined));
    agent(ctx, id).metrics.kpiValue = all.length ? Math.round((all.filter((l) => l.stage === "won").length / all.length) * 100) : 0;
  }
  void won;
};

/** Con muestra suficiente, propone la variante de oferta que más ingresa por oferta presentada. */
function evaluateOfferTest(ctx: TickCtx, id: string): void {
  const t = ctx.d.counters.offerTest;
  if (!t || t.status !== "running" || t.variants.some((v) => v.offered < 40)) return;
  const sorted = [...t.variants].sort((a, b) => revenuePerOffer(b) - revenuePerOffer(a));
  const eur = (n: number) => `${Math.round(n)} €`;
  createDecision(ctx, {
    agentId: id, kind: "pick", risk: "low", dedupeKey: `offer-test-${t.id}`,
    title: "Elegir oferta ganadora (precio / garantía)",
    context: t.variants.map((v) => `${v.label}: ${v.won}/${v.offered} cierres, ${eur(revenuePerOffer(v))} por oferta presentada`).join(" · ") +
      ". Se elige por ingreso por oferta, no por tasa de cierre.",
    options: sorted.map((v, i) => ({ id: v.id, label: `${v.label} (${eur(revenuePerOffer(v))}/oferta)`, description: v.guarantee ? "con garantía" : "sin garantía",
      recommended: i === 0, action: { type: "select_offer_variant" as const, variantId: v.id } })),
  });
}

/** Referidos: cada cliente ganado puede presentar a otro negocio (el lead más barato y que mejor cierra). */
function askReferral(ctx: TickCtx, id: string, client: Lead): void {
  if (!ctx.rng.chance(0.35)) return;
  let src = ctx.d.sources.find((s) => s.id === "referidos");
  if (!src) {
    src = { id: "referidos", name: "Referidos de clientes", active: true, quality: 1, leads: 0, sent: 0, bounces: 0, openedTick: ctx.tick };
    ctx.d.sources.push(src);
  }
  const c = fakeCompany(ctx.rng);
  if (ctx.d.leads.some((l) => l.metadata.website === `https://${c.domain}`)) return;
  track(ctx.d, "leads", 1, ctx.now);
  ctx.d.leads.push({
    id: uid("lead"), company: c.company, contact: fakeContact(ctx.rng), email: `info@${c.domain}`, phone: null, sector: client.sector, city: client.city,
    employees: c.employees, channel: "email", stage: "sourced", score: 0, source: "referidos", variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null,
    lockedBy: null, lockUntilTick: null, history: [{ at: ctx.now, agentId: id, action: "referido", detail: `presentado por ${client.company}` }],
    metadata: { website: `https://${c.domain}`, referredBy: client.id }, createdAt: ctx.now, updatedAt: ctx.now,
  });
  src.leads += 1;
  ctx.d.counters.money.referrals += 1;
  emit(ctx, { agentId: id, type: "task", message: `${client.company} nos presenta a ${c.company} (referido)` });
}

const director: Behavior = async (ctx, id) => {
  if (ctx.tick % ctx.d.policy.directorEveryTicks !== 0) agent(ctx, id).currentTask = "Supervisando el equipo";
};

export const BEHAVIORS: Record<AgentKind, Behavior> = {
  director, strategist, researcher, analyst,
  prospector, enricher, verifier, archivist,
  copywriter, sequencer, messenger, deliverability, ab_tester: abTester,
  caller, objection_handler: objectionHandler, scheduler, closer,
  hook_researcher: hookResearcher, intent_analyst: intentAnalyst, handoff: handoffAgent,
};

/** Orden de ejecución dentro del tick (de arriba abajo del embudo, de abajo arriba para vaciar colas). */
export const RUN_ORDER: AgentKind[] = [
  "handoff", "intent_analyst",
  "closer", "scheduler", "objection_handler", "caller", "messenger",
  "ab_tester", "deliverability", "hook_researcher", "sequencer", "copywriter",
  "archivist", "verifier", "enricher", "prospector",
  "researcher", "strategist", "analyst", "director",
];

export { claim };
