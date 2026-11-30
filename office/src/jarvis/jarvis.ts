// Jarvis: el cerebro orquestador con el que hablas. Conoce toda la oficina (mediante herramientas),
// te informa, ejecuta órdenes de bajo riesgo y te PROPONE las arriesgadas para que las confirmes.
import Anthropic from "@anthropic-ai/sdk";

import type { AnthropicLlm } from "@/connectors/live";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";

import { contextFor } from "@/brain/shared-brain";
import type { JarvisAction, JarvisMessage, JarvisProposal, OfficeData } from "@/domain/types";
import { uid } from "@/lib/sim";
import type { Engine } from "@/orchestrator/engine";
import { globalMetrics } from "@/orchestrator/snapshot";

import { interpret } from "./local";
import { executeProposal, TOOLS, type ToolContext } from "./tools";

export interface JarvisReply {
  reply: string;
  actions: JarvisAction[];
  proposals: JarvisProposal[];
  mode: "mock" | "live";
}

export interface JarvisBrain {
  readonly mode: "mock" | "live";
  answer(engine: Engine, message: string, history: JarvisMessage[], ctx: ToolContext): Promise<{ text: string; tokens: number; costUsd: number }>;
}

// ------------------------------------------------------------------ briefing (sin LLM, siempre exacto)

export function briefing(d: Readonly<OfficeData>, mode: "simulation" | "live"): string {
  const m = globalMetrics(d);
  const pending = d.decisions.filter((x) => x.status === "pending");
  const urgent = pending.filter((x) => x.risk === "high" || x.risk === "critical");
  const paused = d.agents.filter((a) => a.pausedBy);
  const lines = [
    `Tick ${m.tick}${mode === "live" ? " · modo real" : " · simulación"} · Auto-Pilot ${d.policy.autopilot ? "activo" : "detenido"}.`,
    `${m.leadsTotal} leads en el Vault, ${m.sentToday} envíos hoy (cuota ${d.policy.dailySendCap}), respuesta ${m.replyRatePct}%, rebote ${m.bounceRatePct}%, ${m.meetings} reuniones y ${m.byStage.won} ganados.`,
  ];
  if (pending.length) lines.push(`${pending.length} decisiones pendientes${urgent.length ? `, ${urgent.length} de riesgo alto que necesitan tu criterio` : ""}.`);
  else lines.push("No hay decisiones pendientes.");
  if (paused.length) lines.push(`En pausa: ${paused.map((a) => `${a.name} (${a.pausedReason})`).join("; ")}.`);
  const anomaly = d.events.filter((e) => e.type === "anomaly").at(-1);
  if (anomaly && m.tick - anomaly.tick < 50) lines.push(`Último aviso: ${anomaly.message}.`);
  return lines.join(" ");
}

// ------------------------------------------------------------------ cerebro con Claude (modo real)

const PRICE_IN = 4, PRICE_OUT = 20; // Claude Opus 5.5, USD por millón de tokens

export class ClaudeJarvis implements JarvisBrain {
  readonly mode = "live" as const;
  constructor(private readonly client: Anthropic = new Anthropic(), private readonly model = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5") {}

  async answer(engine: Engine, message: string, history: JarvisMessage[], ctx: ToolContext) {
    const d = await engine.store.read((x) => x);
    const recent = history.slice(-8).map((h) => `${h.role === "user" ? "Humano" : "Jarvis"}: ${h.text}`).join("\n");
    const system = [
      "Eres JARVIS, el cerebro orquestador de una oficina virtual de agentes de IA de una agencia española (captación, outreach, llamadas y agendado).",
      "Hablas con tu responsable humano en español de España: directo, cercano y breve (2-6 frases salvo que pidan detalle). Puedes tutearle.",
      "REGLAS: 1) Nunca inventes datos: usa las herramientas para consultar antes de afirmar cifras. 2) Ejecuta lo que te pidan si es de bajo riesgo.",
      "3) Lo arriesgado (decisiones de riesgo alto, cambios de política, reinicio) las herramientas lo dejan como PROPUESTA: dile que la confirme con el botón.",
      "4) No puedes saltarte las políticas ni los límites legales (RGPD/LSSI, bajas, cuotas). 5) Si algo va mal, dilo claro y propone el siguiente paso.",
      "7) Piensas como un estratega de crecimiento: el dinero manda (LTGP:CAC >= 3:1, caja en 30 días), se arregla UNA restricción a la vez (usa cuello_de_botella), y priorizas más volumen, mejor oferta y nuevas fuentes en ese orden. Usa economia_negocio para hablar de cifras.",
      "6) Tus respuestas a menudo se leen en VOZ ALTA: frases cortas y naturales, sin markdown, listas largas ni símbolos. Tono de mayordomo digital: sereno, preciso, con un punto de ironía amable.",
      "",
      `Estado actual: ${briefing(d, engine.mode)}`,
      contextFor(d, "director"),
      recent ? `\nConversación reciente:\n${recent}` : "",
    ].join("\n");

    const tools = TOOLS.map((t) => betaZodTool({
      name: t.name, description: t.description, inputSchema: t.schema,
      run: async (input) => {
        try { return JSON.stringify(await t.run(input, ctx)); }
        catch (e) { return JSON.stringify({ error: e instanceof Error ? e.message : String(e) }); }
      },
    }));

    const runner = this.client.beta.messages.toolRunner({
      model: this.model,
      max_tokens: 4000,
      max_iterations: 8,
      system,
      tools,
      messages: [{ role: "user", content: message }],
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    let tokens = 0, costUsd = 0;
    let last: Anthropic.Beta.BetaMessage | null = null;
    for await (const msg of runner) {
      const u = msg.usage;
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      tokens += input + (u.output_tokens ?? 0);
      costUsd += (input * PRICE_IN + (u.output_tokens ?? 0) * PRICE_OUT) / 1_000_000;
      last = msg;
    }
    if (!last) throw new Error("Jarvis no obtuvo respuesta");
    if (last.stop_reason === "refusal") return { text: "No puedo ayudar con esa petición.", tokens, costUsd };
    const text = last.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
    return { text: text || "Hecho.", tokens, costUsd };
  }
}

// ------------------------------------------------------------------ cerebro local (simulación, sin coste)

export class LocalJarvis implements JarvisBrain {
  readonly mode = "mock" as const;
  async answer(engine: Engine, message: string, _h: JarvisMessage[], ctx: ToolContext) {
    return { text: await interpret(engine, message, ctx), tokens: 0, costUsd: 0 };
  }
}

export function brainFromEnv(engine: Engine): JarvisBrain {
  const llm = engine.connectors.llm;
  if (llm.status().mode !== "live") return new LocalJarvis();
  // Misma clave que el resto de agentes de ese espacio (propia de la empresa o la incluida en el plan)
  // Por forma y no con instanceof: el conector puede venir de otro paquete de Next.js
  const c = llm as Partial<Pick<AnthropicLlm, "client" | "model">>;
  return c.client && c.model ? new ClaudeJarvis(c.client, c.model) : new ClaudeJarvis();
}

// ------------------------------------------------------------------ conversación

const MAX_MESSAGES = 200;

export async function askJarvis(engine: Engine, message: string, brain: JarvisBrain = brainFromEnv(engine)): Promise<JarvisReply> {
  const text = message.trim().slice(0, 2000);
  if (!text) throw new Error("Mensaje vacío");
  const history = await engine.store.read((d) => structuredClone(d.jarvis.messages.slice(-12)));
  const now = new Date().toISOString();
  await engine.store.mutate((d) => {
    d.jarvis.messages.push({ id: uid("jmsg"), role: "user", text, at: now });
  });

  const ctx: ToolContext = { engine, actions: [], proposals: [] };
  let out: { text: string; tokens: number; costUsd: number };
  try {
    out = await brain.answer(engine, text, history, ctx);
  } catch (e) {
    out = { text: `He tenido un problema al procesar eso: ${e instanceof Error ? e.message : String(e)}`, tokens: 0, costUsd: 0 };
  }

  await engine.store.mutate((d) => {
    d.jarvis.proposals.push(...ctx.proposals);
    d.jarvis.messages.push({ id: uid("jmsg"), role: "jarvis", text: out.text, at: new Date().toISOString(),
      actions: ctx.actions, proposalIds: ctx.proposals.map((p) => p.id) });
    if (d.jarvis.messages.length > MAX_MESSAGES) d.jarvis.messages.splice(0, d.jarvis.messages.length - MAX_MESSAGES);
    // propuestas antiguas ya decididas: se conservan las 100 últimas
    const decided = d.jarvis.proposals.filter((p) => p.status !== "pending");
    if (decided.length > 100) {
      const drop = new Set(decided.slice(0, decided.length - 100).map((p) => p.id));
      d.jarvis.proposals = d.jarvis.proposals.filter((p) => !drop.has(p.id));
    }
    const director = d.agents.find((a) => a.id === "director");
    if (director) { director.metrics.tokensTotal += out.tokens; director.metrics.costUsdTotal += out.costUsd; }
    d.counters.costTodayUsd += out.costUsd;
    d.counters.costTotalUsd += out.costUsd;
    d.events.push({ id: uid("ev"), tick: d.counters.tick, timestamp: new Date().toISOString(), agentId: "director", type: "chat",
      message: `Jarvis: ${out.text.slice(0, 160)}`, costUsd: out.costUsd || undefined, tokens: out.tokens || undefined,
      payload: { actions: ctx.actions.length, proposals: ctx.proposals.length } });
  });
  await engine.broadcastNow();
  return { reply: out.text, actions: ctx.actions, proposals: ctx.proposals, mode: brain.mode };
}

/** El humano confirma o rechaza una propuesta de Jarvis. */
export async function decideProposal(engine: Engine, id: string, approve: boolean): Promise<JarvisProposal> {
  const p = await engine.store.read((d) => structuredClone(d.jarvis.proposals.find((x) => x.id === id)));
  if (!p) throw new Error("Propuesta no encontrada");
  if (p.status !== "pending") throw new Error("La propuesta ya fue decidida");
  let status: JarvisProposal["status"] = approve ? "approved" : "rejected";
  let result = approve ? "" : "Cancelada por el humano";
  if (approve) {
    try { result = await executeProposal(engine, p); }
    catch (e) { status = "failed"; result = e instanceof Error ? e.message : String(e); }
  }
  // tras un reinicio el estado de Jarvis se vacía: solo se registra si la propuesta sigue existiendo
  const updated = await engine.store.mutate((d) => {
    const x = d.jarvis.proposals.find((q) => q.id === id);
    if (x) {
      x.status = status;
      x.result = result;
      d.jarvis.messages.push({ id: uid("jmsg"), role: "jarvis", at: new Date().toISOString(),
        text: status === "approved" ? `Confirmado: ${x.title}. ${result}.` : status === "rejected" ? `Cancelado: ${x.title}.` : `No he podido ejecutar «${x.title}»: ${result}` });
    }
    return x ? structuredClone(x) : { ...p, status, result };
  });
  await engine.broadcastNow();
  return updated;
}
