// Agentes de campaña y entrega a humano:
//   Ganchos            → escribe la frase de apertura personal de cada empresa.
//   Analista de interés → clasifica cada respuesta (listo, pregunta, más adelante, no, baja, fuera de la oficina).
//   Entrega            → prepara la ficha de visita y pasa el interesado a una persona (sale de los automatismos).
import { OPT_OUT, sectorOf, type Campaign } from "@/campaigns/asturias";
import type { Handoff, IntentCategory, Lead, VisitBrief } from "@/domain/types";
import { agent, charge, countFunnel, did, emit, fail, moveLead, queue, release, suppress, type TickCtx } from "@/orchestrator/context";
import { track } from "@/orchestrator/usage";
import { uid } from "@/lib/sim";
import { ensureReferralCode } from "@/orchestrator/referral";
import { markInterested } from "@/orchestrator/goals";
import { provenTechniques } from "@/orchestrator/calls";
import { networkTechniques } from "@/orchestrator/network";

import { IntentClassification, LeadHook, ReplyAnswer, VisitBriefOut } from "./schemas";

type Behavior = (ctx: TickCtx, id: string) => Promise<void>;
const capOf = (ctx: TickCtx, id: string) => Math.max(1, agent(ctx, id).capacity);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Rellena los marcadores de la campaña con los datos del lead. */
export function renderCampaign(template: string, lead: Lead, c: Campaign): string {
  const sector = sectorOf(c, lead.sector);
  const hook = typeof lead.metadata.hook === "string" && lead.metadata.hook ? lead.metadata.hook
    : (sector?.hooks[0] ?? `Muchas empresas de ${lead.sector} pierden clientes por no poder atender a tiempo el teléfono y el correo.`);
  const idea = sector?.ideas[0] ?? "que las llamadas y los emails se atiendan siempre y los presupuestos tengan seguimiento.";
  const fill = (t: string) => t.replaceAll("{{empresa}}", lead.company).replaceAll("{{ciudad}}", lead.city || c.region)
    .replaceAll("{{provincia}}", c.provinceOf?.[lead.city] ?? c.region)
    .replaceAll("{{sector}}", lead.sector).replaceAll("{{contacto}}", lead.contact || "");
  return fill(template.replaceAll("{{gancho}}", hook).replaceAll("{{idea}}", idea.charAt(0).toLowerCase() + idea.slice(1)).replaceAll("{{firma}}", c.signature))
    .replace(/Hola ,/g, "Hola,").replace(/ ,/g, ",");
}

/** Email completo de un paso de la secuencia, con el pie de baja obligatorio. */
export function campaignEmail(c: Campaign, step: number, lead: Lead, subjectOverride?: string): { subject: string; body: string } {
  const s = c.steps[Math.min(step, c.steps.length - 1)]!;
  return { subject: renderCampaign(subjectOverride ?? s.subject, lead, c), body: `${renderCampaign(s.body, lead, c)}\n\n${OPT_OUT}` };
}

// ------------------------------------------------------------------ Ganchos

export const hookResearcher: Behavior = async (ctx, id) => {
  const c = ctx.d.campaign;
  if (!c) { if (ctx.tick % 10 === 0) did(ctx, id, "Sin campaña activa", 0); return; }
  for (const lead of queue(ctx, id, (l) => (l.stage === "qualified" || l.stage === "verified") && !!l.email && !l.metadata.hook, capOf(ctx, id))) {
    try {
      const sector = sectorOf(c, lead.sector);
      let hook: string;
      if (ctx.mode === "simulation") {
        const tpl = sector ? ctx.rng.pick(sector.hooks) : `Muchas empresas de ${lead.sector} en ${lead.city} pierden clientes por no poder atender a tiempo el teléfono y el correo.`;
        hook = tpl.replaceAll("{{empresa}}", lead.company).replaceAll("{{ciudad}}", lead.city || c.region);
      } else {
        const a = agent(ctx, id);
        const r = await ctx.connectors.llm.complete({
          system: `${a.systemPrompt}\nReglas: ${a.baseRules.join("; ")}\nOferta: ${c.offer.name}: ${c.offer.promise}`,
          prompt: `Empresa: ${lead.company} · sector: ${lead.sector} · municipio: ${lead.city || c.region} (${c.region}) · web: ${lead.metadata.website ?? "desconocida"}.\n` +
            `Dolores típicos del sector: ${(sector?.pains ?? []).join("; ") || "atención telefónica y seguimiento de clientes"}.\n` +
            `Ejemplos de gancho: ${(sector?.hooks ?? []).join(" | ")}\nEscribe el gancho para esta empresa.`,
          schema: LeadHook, schemaName: "LeadHook", effort: "low", maxTokens: 400,
        });
        charge(ctx, id, r);
        hook = r.output.hook;
      }
      lead.metadata.hook = clip(hook.trim(), 400);
      agent(ctx, id).metrics.kpiValue++;
      did(ctx, id, `Gancho para ${lead.company}`);
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
};

// ------------------------------------------------------------------ Analista de interés

/** Clasificación simulada (modo demostración): la respuesta «positiva» del simulador suele ser interés real. */
function simulateIntent(ctx: TickCtx, lead: Lead): IntentClassification {
  const r = ctx.rng.next();
  const answered = Number(lead.metadata.answered ?? 0);
  if (lead.metadata.positive) {
    const category: IntentCategory = answered > 0 ? (r < 0.75 ? "listo" : "mas_adelante") : r < 0.55 ? "listo" : r < 0.82 ? "pregunta" : r < 0.94 ? "mas_adelante" : "fuera_oficina";
    const reason = { listo: "Pide que le llamen para ver la visita", pregunta: "Pregunta cómo funciona y cuánto cuesta", mas_adelante: "Ahora no es buen momento",
      fuera_oficina: "Respuesta automática de vacaciones", no_interesado: "", baja: "" }[category];
    return { category, reason, signals: category === "listo" ? ["«llámeme y lo vemos»"] : [], bestTime: category === "listo" ? ctx.rng.pick(["por las mañanas", "después de las 16:00", "lunes o martes"]) : null, phone: null };
  }
  const category: IntentCategory = r < 0.7 ? "no_interesado" : r < 0.9 ? "mas_adelante" : "baja";
  return { category, reason: category === "baja" ? "Pide no recibir más correos" : category === "mas_adelante" ? "Quizá más adelante" : "No le interesa", signals: [], bestTime: null, phone: null };
}

export const intentAnalyst: Behavior = async (ctx, id) => {
  const c = ctx.d.campaign;
  for (const lead of queue(ctx, id, (l) => l.stage === "replied" && l.metadata.needsIntent === true, capOf(ctx, id))) {
    try {
      let cls: IntentClassification;
      const text = typeof lead.metadata.replyText === "string" ? lead.metadata.replyText : "";
      if (ctx.mode === "simulation" || !text) {
        cls = ctx.mode === "simulation" ? simulateIntent(ctx, lead)
          : { category: lead.metadata.positive ? "pregunta" : "no_interesado", reason: "Respuesta sin texto", signals: [], bestTime: null, phone: null };
      } else {
        const a = agent(ctx, id);
        const r = await ctx.connectors.llm.complete({
          system: `${a.systemPrompt}\nReglas: ${a.baseRules.join("; ")}\nEs «listo» si cumple alguno de: ${(c?.readyCriteria ?? []).join("; ")}.`,
          prompt: `Empresa: ${lead.company} (${lead.sector}, ${lead.city}). Su respuesta:\n"""${clip(text, 3000)}"""\nClasifícala.`,
          schema: IntentClassification, schemaName: "IntentClassification", effort: "low", maxTokens: 600,
        });
        charge(ctx, id, r);
        cls = r.output;
      }
      delete lead.metadata.needsIntent;
      lead.metadata.intent = cls.category;
      if (cls.phone && !lead.phone) lead.phone = cls.phone.slice(0, 40);
      agent(ctx, id).metrics.kpiValue++;
      emit(ctx, { agentId: id, type: "reply", message: `${lead.company}: ${labelOf(cls.category)} (${cls.reason})`, payload: { leadId: lead.id, intent: cls.category } });
      lead.history.push({ at: ctx.now, agentId: id, action: "interés", detail: `${labelOf(cls.category)}: ${cls.reason}` });
      switch (cls.category) {
        case "listo":
          lead.metadata.readyForHandoff = true;
          lead.metadata.intentReason = clip(cls.reason, 300);
          lead.metadata.intentSignals = clip(cls.signals.join(" · "), 300);
          if (cls.bestTime) lead.metadata.bestTime = clip(cls.bestTime, 80);
          break;
        case "pregunta":
          await answerQuestion(ctx, id, lead, c);
          break;
        case "mas_adelante":
          // Nutrición: se recontacta pasado el plazo de reactivación con un mensaje nuevo
          lead.metadata.softLost = true;
          lead.metadata.lostTick = ctx.tick;
          lead.metadata.lostAt = ctx.now;
          moveLead(ctx, lead, "lost", id, "más adelante (se recontactará)");
          break;
        case "no_interesado":
          moveLead(ctx, lead, "lost", id, "no interesado");
          break;
        case "baja":
          suppress(ctx, lead.email);
          moveLead(ctx, lead, "unsubscribed", id, "pidió la baja");
          break;
        case "fuera_oficina":
          lead.lastTouchTick = ctx.tick;
          lead.lastTouchAt = ctx.now;
          moveLead(ctx, lead, "contacted", id, "fuera de la oficina: se reintenta más tarde");
          break;
      }
      did(ctx, id, `Respuesta de ${lead.company}: ${labelOf(cls.category)}`);
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
};

const labelOf = (c: IntentCategory) => ({ listo: "interesado listo", pregunta: "tiene una pregunta", mas_adelante: "más adelante", no_interesado: "no interesado", baja: "baja", fuera_oficina: "fuera de la oficina" })[c];

/** Responde una pregunta por email y deja la conversación abierta (máx. 2 respuestas; a la tercera, a una persona). */
async function answerQuestion(ctx: TickCtx, id: string, lead: Lead, c: Campaign | null | undefined): Promise<void> {
  const answered = Number(lead.metadata.answered ?? 0);
  if (answered >= 2 || !lead.email) { lead.metadata.readyForHandoff = true; lead.metadata.intentReason = "Sigue preguntando: mejor que le llame una persona"; return; }
  const sector = c ? sectorOf(c, lead.sector) : undefined;
  let subject = `Re: ${lead.company}`;
  let body: string;
  if (ctx.mode === "simulation") {
    body = `Hola ${lead.contact || ""},\n\nGracias por responder. En pocas palabras: ${c?.offer.promise ?? "un equipo digital que atiende y hace seguimiento por usted"} ` +
      `El precio depende de lo que necesite cubrir; lo mejor es que se lo enseñe en ${lead.city || "su negocio"} en 20 minutos y le diga números de su caso. ¿Le viene bien esta semana?`;
  } else {
    const a = agent(ctx, id);
    const r = await ctx.connectors.llm.complete({
      system: `Respondes en nombre de un comercial a una empresa que ha preguntado por la oferta. Breve, claro, sin presión y sin inventar precios ni datos. Termina proponiendo una visita de 20 minutos o una llamada.\nOferta: ${c?.offer.name ?? "Oficina virtual con IA"}: ${c?.offer.promise ?? ""}\nObjeciones y respuestas: ${(sector?.objections ?? []).map((o) => `${o.q} → ${o.a}`).join(" | ")}`,
      prompt: `Empresa: ${lead.company} (${lead.sector}, ${lead.city}). Su mensaje:\n"""${clip(String(lead.metadata.replyText ?? ""), 2500)}"""`,
      schema: ReplyAnswer, schemaName: "ReplyAnswer", effort: "low", maxTokens: 900,
    });
    charge(ctx, a.id, r);
    subject = r.output.subject || subject;
    body = r.output.body;
  }
  const full = `${body}\n\n${c?.signature ?? ""}\n\n${OPT_OUT}`.replace(/\n{3,}/g, "\n\n");
  const sent = await ctx.connectors.email.send({ leadId: lead.id, to: lead.email, subject, body: full, variantId: lead.variantId },
    { rng: ctx.rng, variantReplyRate: 0.6, sourceQuality: 1, sectorAffinity: 1 });
  charge(ctx, id, sent);
  ctx.d.counters.sentToday++;
  track(ctx.d, "sends", 1, ctx.now);
  lead.metadata.answered = answered + 1;
  lead.lastTouchTick = ctx.tick;
  lead.lastTouchAt = ctx.now;
  moveLead(ctx, lead, "contacted", id, "pregunta respondida por email");
  // Simulación: suele contestar a la respuesta
  if (sent.simulated?.replyInTicks || ctx.mode === "simulation") lead.metadata.simReplyAt = ctx.tick + (sent.simulated?.replyInTicks ?? ctx.rng.int(3, 8));
}

// ------------------------------------------------------------------ Entrega

function simulatedBrief(lead: Lead, c: Campaign | null | undefined): VisitBrief {
  const sector = c ? sectorOf(c, lead.sector) : undefined;
  return {
    summary: `${lead.company} (${lead.sector}, ${lead.city}) ${lead.metadata.inbound ? "ha venido por su cuenta" : "ha respondido con interés"}: ${String(lead.metadata.intentReason ?? "quiere saber más")}.`,
    whyNow: sector?.pains[0] ?? "Quiere atender mejor a sus clientes sin contratar más personal.",
    hook: typeof lead.metadata.hook === "string" ? lead.metadata.hook : (sector?.hooks[0] ?? ""),
    proposal: `${c?.offer.name ?? "Oficina virtual con IA"} para ${lead.sector}: ${sector?.ideas[0] ?? c?.offer.promise ?? ""}`,
    callScript: [
      `Saluda a ${lead.contact || "la persona que respondió"} y recuerda su respuesta.`,
      `Pregunta cómo gestionan hoy ${sector?.pains[0]?.toLowerCase() ?? "las llamadas y los emails"}.`,
      "Cuantifica: cuántas llamadas o consultas se pierden a la semana y cuánto vale un cliente.",
      `Propón la visita de 20 minutos en ${lead.city || "su negocio"} con dos huecos concretos.`,
    ],
    likelyObjections: (sector?.objections ?? []).slice(0, 3),
    bestTime: typeof lead.metadata.bestTime === "string" ? lead.metadata.bestTime : null,
  };
}

export const handoffAgent: Behavior = async (ctx, id) => {
  const c = ctx.d.campaign;
  for (const lead of queue(ctx, id, (l) => l.metadata.readyForHandoff === true && !l.handoff, capOf(ctx, id))) {
    try {
      let brief: VisitBrief;
      if (ctx.mode === "simulation") brief = simulatedBrief(lead, c);
      else {
        const a = agent(ctx, id);
        const sector = c ? sectorOf(c, lead.sector) : undefined;
        const r = await ctx.connectors.llm.complete({
          system: `${a.systemPrompt}\nReglas: ${a.baseRules.join("; ")}\nOferta: ${c?.offer.name ?? ""}: ${c?.offer.promise ?? ""}\nPlaybook del sector: dolores ${(sector?.pains ?? []).join("; ")}; ideas ${(sector?.ideas ?? []).join("; ")}; objeciones ${(sector?.objections ?? []).map((o) => `${o.q} → ${o.a}`).join(" | ")}`,
          prompt: `Empresa: ${lead.company} · ${lead.sector} · ${lead.city} · contacto: ${lead.contact || "?"} · teléfono: ${lead.phone ?? "?"}\n` +
            `Gancho usado: ${lead.metadata.hook ?? "-"}\nSu respuesta: """${clip(String(lead.metadata.replyText ?? ""), 2500)}"""\nMotivo del interés: ${lead.metadata.intentReason ?? "-"}\nPrepara la ficha de visita.`,
          schema: VisitBriefOut, schemaName: "VisitBriefOut", effort: "medium", maxTokens: 1500,
        });
        charge(ctx, id, r);
        brief = { ...r.output, bestTime: r.output.bestTime ?? (typeof lead.metadata.bestTime === "string" ? lead.metadata.bestTime : null) };
      }
      // Lo que ya ha funcionado en llamadas reales de este sector va primero en el guion
      const proven = provenTechniques(ctx.d, lead.sector);
      const fromNet = proven.length ? [] : networkTechniques(ctx.d, lead.sector);
      const tips = [...proven.map((t) => `✅ Probado en tus llamadas de ${lead.sector}: ${t.label}${t.example ? ` («${t.example}»)` : ""}`),
        ...fromNet.map((t) => `🌐 Funciona en otras empresas de ${lead.sector}: ${t.label} (${Math.round(t.yesRate * 100)} % de «sí»)`)];
      if (tips.length) brief = { ...brief, callScript: [...tips, ...brief.callScript].slice(0, 10) };
      const h: Handoff = {
        status: "ready", readyAt: ctx.now, updatedAt: ctx.now,
        intent: { category: "listo", reason: String(lead.metadata.intentReason ?? "Interés real"), signals: String(lead.metadata.intentSignals ?? "").split(" · ").filter(Boolean) },
        replyText: typeof lead.metadata.replyText === "string" ? lead.metadata.replyText : null,
        brief, visitAt: null, notifiedAt: null, notes: [],
      };
      lead.handoff = h;
      markInterested(ctx.d, lead, ctx.now);
      delete lead.metadata.readyForHandoff;
      lead.updatedAt = ctx.now;
      lead.history.push({ at: ctx.now, agentId: id, action: "entregado", detail: "interesado listo: pasa a una persona" });
      agent(ctx, id).metrics.kpiValue++;
      emit(ctx, { agentId: id, type: "task", message: `🔥 Interesado listo: ${lead.company} (${lead.city})`, payload: { leadId: lead.id } });
      ctx.d.jarvis.messages.push({ id: uid("jmsg"), role: "jarvis", at: ctx.now,
        text: `🔥 Nuevo interesado listo para llamar: ${lead.company} (${lead.sector}, ${lead.city}). ${brief.summary} Tienes su ficha de visita en «Interesados».` });
      did(ctx, id, `Ficha de visita: ${lead.company}`);
    } catch (e) { fail(ctx, id, e); } finally { release(lead); }
  }
  // KPI: interesados entregados pendientes de llamar
  if (ctx.tick % 5 === 0) {
    const waiting = ctx.d.leads.filter((l) => l.handoff?.status === "ready").length;
    if (waiting) agent(ctx, id).currentTask = `${waiting} interesado${waiting === 1 ? "" : "s"} esperando tu llamada`;
  }
};

/** Cambios que hace la persona sobre un interesado (llamado, visita, ganado, más adelante, descartado). */
export function updateHandoffIn(ctx: Pick<TickCtx, "d" | "now" | "tick"> & Partial<TickCtx>, lead: Lead, patch: { status?: Handoff["status"]; note?: string; visitAt?: string | null }, by: string): void {
  const h = lead.handoff;
  if (!h) throw new Error("Este lead no está en la bandeja de interesados");
  if (patch.note?.trim()) h.notes.push({ at: ctx.now, by, text: clip(patch.note.trim(), 1000) });
  if (patch.visitAt !== undefined) h.visitAt = patch.visitAt;
  if (patch.status && patch.status !== h.status) {
    h.status = patch.status;
    lead.history.push({ at: ctx.now, agentId: "handoff", action: `interesado: ${patch.status}`, detail: by });
    if (patch.status === "visit") countFunnel(ctx.d, lead, "meeting");
    if (patch.status === "won") ensureReferralCode(lead); // su enlace para recomendarnos
  }
  h.updatedAt = ctx.now;
  lead.updatedAt = ctx.now;
}
