import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import type { OfficeData } from "@/domain/types";
import { askJarvis, briefing, ClaudeJarvis, decideProposal, LocalJarvis } from "@/jarvis/jarvis";
import { findAgent } from "@/jarvis/tools";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

const engine = (seed = 3) => new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(seed), mode: "simulation" });
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);
const local = new LocalJarvis();
const ask = (e: Engine, m: string) => askJarvis(e, m, local);

function addDecision(e: Engine, risk: "low" | "medium" | "high" | "critical", id = `d_${risk}`) {
  return e.store.mutate((d) => {
    d.decisions.push({ id, agentId: "closer", kind: "approve", title: `Decisión ${risk}`, context: "ctx", risk, status: "pending", createdTick: d.counters.tick,
      createdAt: new Date().toISOString(), resolution: null,
      options: [{ id: "a", label: "Opción A", description: "", action: { type: "noop" }, recommended: true }, { id: "b", label: "Opción B", description: "", action: { type: "noop" } }] });
  });
}

describe("Jarvis · intérprete local (simulación)", () => {
  it("el resumen usa datos reales y coincide con el briefing", async () => {
    const e = engine();
    await e.runTicks(60);
    const r = await ask(e, "¿Cómo vamos?");
    const d = await read(e);
    expect(r.reply).toContain(`tick ${d.counters.tick}`);
    expect(r.reply).toContain(`${d.leads.length} leads`);
    expect(briefing(d, "simulation")).toContain(`Tick ${d.counters.tick}`);
  });

  it("ejecuta órdenes de bajo riesgo y deja constancia", async () => {
    const e = engine();
    let r = await ask(e, "lanza 30 ciclos");
    expect(r.actions[0]!.tool).toBe("ejecutar_ciclos");
    expect((await read(e)).counters.tick).toBe(30);
    r = await ask(e, "pausa el email");
    expect((await read(e)).agents.find((a) => a.id === "sequencer")!.pausedBy).toBe("human");
    r = await ask(e, "reanuda el email");
    expect((await read(e)).agents.find((a) => a.id === "sequencer")!.pausedBy).toBeNull();
    r = await ask(e, "activa el piloto automático cada 2 s");
    expect((await read(e)).policy).toMatchObject({ autopilot: true, tickMs: 2000 });
    r = await ask(e, "para el piloto");
    expect((await read(e)).policy.autopilot).toBe(false);
    r = await ask(e, "recuerda: no contactar academias los viernes");
    expect((await read(e)).brain.some((b) => b.content === "no contactar academias los viernes" && b.category === "rule")).toBe(true);
    const d = await read(e);
    expect(d.jarvis.messages.filter((m) => m.role === "user")).toHaveLength(6);
    expect(d.jarvis.messages.filter((m) => m.role === "jarvis")).toHaveLength(6);
  });

  it("resuelve en bloque solo lo de riesgo bajo; lo medio lo propone; lo alto nunca", async () => {
    const e = engine();
    await addDecision(e, "low"); await addDecision(e, "medium"); await addDecision(e, "high");
    let r = await ask(e, "aprueba las de bajo riesgo");
    let d = await read(e);
    expect(d.decisions.find((x) => x.id === "d_low")!.resolution?.by).toBe("human");
    expect(d.decisions.find((x) => x.id === "d_medium")!.status).toBe("pending");
    expect(d.decisions.find((x) => x.id === "d_high")!.status).toBe("pending");
    r = await ask(e, "aprueba todas las de riesgo medio");
    expect(r.proposals).toHaveLength(1);
    d = await read(e);
    expect(d.decisions.find((x) => x.id === "d_medium")!.status).toBe("pending"); // aún no: es una propuesta
    await decideProposal(e, r.proposals[0]!.id, true);
    d = await read(e);
    expect(d.decisions.find((x) => x.id === "d_medium")!.status).toBe("resolved");
    expect(d.decisions.find((x) => x.id === "d_high")!.status).toBe("pending");
  });

  it("los cambios de política y el reinicio siempre son propuestas (confirmar / cancelar)", async () => {
    const e = engine();
    await e.runTicks(10);
    let r = await ask(e, "sube la cuota diaria a 400");
    expect(r.proposals[0]!.tool).toBe("cambiar_politica");
    expect((await read(e)).policy.dailySendCap).toBe(300);
    await decideProposal(e, r.proposals[0]!.id, true);
    expect((await read(e)).policy.dailySendCap).toBe(400);
    await expect(decideProposal(e, r.proposals[0]!.id, true)).rejects.toThrow(/ya fue decidida/);

    r = await ask(e, "reinicia todo");
    expect(r.proposals[0]!.risk).toBe("critical");
    await decideProposal(e, r.proposals[0]!.id, false);
    expect((await read(e)).counters.tick).toBe(10);
    expect((await read(e)).jarvis.proposals.find((p) => p.id === r.proposals[0]!.id)!.status).toBe("rejected");
  });

  it("busca leads por palabras (plurales incluidos) y describe agentes", async () => {
    const e = engine();
    await e.store.mutate((d) => {
      const now = new Date().toISOString();
      d.leads.push({ id: "l1", company: "Clínica Dental Sol", contact: "", email: "a@b.es", phone: null, sector: "clínica dental", city: "Madrid", employees: 10,
        channel: "email", stage: "qualified", score: 80, source: "x", variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null,
        lockedBy: null, lockUntilTick: null, history: [], metadata: {}, createdAt: now, updatedAt: now });
    });
    expect((await ask(e, "busca clínicas en Madrid")).reply).toContain("Clínica Dental Sol");
    expect((await ask(e, "busca talleres en Bilbao")).reply).toContain("No encuentro");
    expect((await ask(e, "¿qué hace el agente de voz?")).reply).toMatch(/^Agente de voz está/);
  });

  it("encuentra agentes por nombre, alias o id", async () => {
    const d = await read(engine());
    expect(findAgent(d.agents, "el email")?.id).toBe("sequencer");
    expect(findAgent(d.agents, "Agente de voz")?.id).toBe("caller");
    expect(findAgent(d.agents, "calendario")?.id).toBe("scheduler");
    expect(findAgent(d.agents, "Jarvis")?.id).toBe("director");
    expect(findAgent(d.agents, "copywriter")?.id).toBe("copywriter");
    expect(findAgent(d.agents, "xyz")).toBeUndefined();
  });

  it("no se pausa a sí mismo y responde con ayuda ante lo que no entiende", async () => {
    const e = engine();
    expect((await ask(e, "pausa a jarvis")).reply).toMatch(/no se pausa/);
    expect((await ask(e, "cuéntame un chiste")).reply).toContain("Puedo, por ejemplo");
  });
});

describe("Jarvis · Claude (bucle real de herramientas con fetch simulado)", () => {
  it("llama a una herramienta, recibe el resultado y responde; suma coste de todas las iteraciones", async () => {
    const bodies: Record<string, unknown>[] = [];
    let step = 0;
    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      step++;
      const base = { type: "message", role: "assistant", model: "claude-opus-5-5", stop_sequence: null };
      const payload = step === 1
        ? { ...base, id: "m1", stop_reason: "tool_use", usage: { input_tokens: 1000, output_tokens: 50 },
          content: [{ type: "tool_use", id: "tu_1", name: "ejecutar_ciclos", input: { n: 5 } }] }
        : { ...base, id: "m2", stop_reason: "end_turn", usage: { input_tokens: 1200, output_tokens: 80 },
          content: [{ type: "text", text: "Listo: 5 ciclos ejecutados." }] };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const brain = new ClaudeJarvis(new Anthropic({ apiKey: "t", fetch: fakeFetch, maxRetries: 0 }));
    const e = engine();
    const r = await askJarvis(e, "avanza 5 ciclos", brain);
    expect(r.reply).toBe("Listo: 5 ciclos ejecutados.");
    expect(r.mode).toBe("live");
    expect(r.actions).toEqual([{ tool: "ejecutar_ciclos", summary: "5 ciclos ejecutados" }]);
    expect((await read(e)).counters.tick).toBe(5);
    // primera petición: herramientas, modelo, fallback y contexto del estado
    const first = bodies[0]!;
    expect(first.model).toBe("claude-opus-5-5");
    expect(first.fallbacks).toBe("default");
    expect((first.tools as { name: string }[]).map((t) => t.name)).toContain("resolver_decision");
    expect(String(first.system)).toContain("JARVIS");
    expect(String(first.system)).toContain("Estado actual");
    // segunda petición: incluye el resultado de la herramienta
    const msgs = bodies[1]!.messages as { role: string; content: { type: string; tool_use_id?: string; content?: unknown }[] }[];
    const toolResult = msgs.at(-1)!.content.find((c) => c.type === "tool_result")!;
    expect(toolResult.tool_use_id).toBe("tu_1");
    expect(JSON.stringify(toolResult.content)).toContain('\\"tick\\":5');
    // coste sumado de las dos iteraciones (2200 entrada, 130 salida)
    const d = await read(e);
    expect(d.agents.find((a) => a.id === "director")!.metrics.tokensTotal).toBe(2330);
    // (el coste global incluye además lo que costaron los 5 ciclos simulados; aquí medimos solo a Jarvis)
    const chat = d.events.filter((x) => x.type === "chat" && x.message.startsWith("Jarvis:")).at(-1)!;
    expect(chat.costUsd).toBeCloseTo((2200 * 4 + 130 * 20) / 1e6, 8);
    expect(chat.tokens).toBe(2330);
  });

  it("si Claude falla, Jarvis responde con el error en vez de romperse", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), { status: 529 })) as typeof fetch;
    const brain = new ClaudeJarvis(new Anthropic({ apiKey: "t", fetch: fakeFetch, maxRetries: 0 }));
    const r = await askJarvis(engine(), "hola", brain);
    expect(r.reply).toMatch(/problema/);
  });
});
