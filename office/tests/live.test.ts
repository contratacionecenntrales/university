// Integración en MODO REAL contra un servidor de webhooks local (hace de n8n) y el SDK de Anthropic con fetch simulado.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { buildConnectors } from "@/connectors";
import { AnthropicLlm } from "@/connectors/live";
import { MemoryAdapter } from "@/db/adapters";
import type { OfficeData } from "@/domain/types";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

type Call = { path: string; body: Record<string, unknown>; auth: string | undefined };
const calls: Call[] = [];
let server: Server;
let base = "";
let failEnrich = false;
let callSeq = 0;

const readBody = (req: IncomingMessage) => new Promise<string>((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b)); });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = JSON.parse((await readBody(req)) || "{}");
    calls.push({ path: req.url ?? "", body, auth: req.headers.authorization });
    const json = (x: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(x)); };
    switch (req.url) {
      case "/leads":
        return json({ leads: [
          { company: "Clínica Dental Webhook", sector: "clínica dental", city: "Madrid", employees: 12, website: "https://dentalwebhook.es", email: "info@dentalwebhook.es", phone: "+34 600 111 222" },
          { company: "", sector: "x" },                       // inválido: sin empresa
          { company: "Email Roto SL", email: "no-es-email" },  // inválido: email mal formado
          { company: "Fisio Webhook", sector: "fisioterapia", city: "Valencia", employees: "8", website: "https://fisiowebhook.es", email: "hola@fisiowebhook.es" },
        ] });
      case "/enrich":
        if (failEnrich) return json({ error: "caído" }, 500);
        return json({ contact: "Laura Webhook", found: true, employees: 15 });
      case "/email": return json({ status: "delivered", costUsd: 0.001 });
      case "/whatsapp": return json({ status: "queued" });
      case "/voice": callSeq++; return json({ queued: true });
      case "/calendar": return json({ booked: true, slot: "2026-12-01T10:00:00.000Z" });
      case "/crm": return json({ ok: true });
      default: return json({ error: "no" }, 404);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    OFFICE_MODE: "live", LLM_MODE: "mock", WEBHOOK_TOKEN: "tok-123",
    LEADS_WEBHOOK_URL: `${base}/leads`, ENRICH_WEBHOOK_URL: `${base}/enrich`, EMAIL_WEBHOOK_URL: `${base}/email`,
    WHATSAPP_WEBHOOK_URL: `${base}/whatsapp`, VOICE_WEBHOOK_URL: `${base}/voice`, CALENDAR_WEBHOOK_URL: `${base}/calendar`, CRM_WEBHOOK_URL: `${base}/crm`,
  });
});

afterAll(() => {
  server.close();
  for (const k of ["OFFICE_MODE", "LLM_MODE", "WEBHOOK_TOKEN", "LEADS_WEBHOOK_URL", "ENRICH_WEBHOOK_URL", "EMAIL_WEBHOOK_URL",
    "WHATSAPP_WEBHOOK_URL", "VOICE_WEBHOOK_URL", "CALENDAR_WEBHOOK_URL", "CRM_WEBHOOK_URL"]) delete process.env[k];
});

const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);

describe("modo real con webhooks", () => {
  it("todos los conectores salvo el LLM pasan a 'live'", () => {
    const st = Object.fromEntries(Object.values(buildConnectors()).map((c) => [c.status().id, c.status().mode]));
    expect(st).toEqual({ llm: "mock", leads: "live", enrichment: "live", email: "live", whatsapp: "live", voice: "live", calendar: "live", crm: "live", metaads: "mock" });
  });

  it("recorre el embudo con webhooks reales, valida datos externos y respeta los plazos reales", async () => {
    // Reloj controlado: martes 1 de diciembre de 2026, 11:00 en Madrid (horario laboral)
    const clock = () => new Date("2026-12-01T10:00:00Z");
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(1), mode: "live", clock });
    await e.store.mutate((d) => { d.sources = [{ id: "n8n", name: "n8n", active: true, quality: 0.9, leads: 0, sent: 0, bounces: 0, openedTick: 0 }]; });
    await e.runTicks(6);
    let d = await read(e);

    // España exige consentimiento: sin la autorización expresa del titular, el primer email queda retenido
    expect(calls.filter((c) => c.path === "/email")).toHaveLength(0);
    expect(d.leads.filter((l) => l.metadata.legalHold).length).toBe(2);
    await e.setColdEmailAck("ES", true, "titular@test");
    expect((await read(e)).leads.some((l) => l.metadata.legalHold)).toBe(false);
    await e.runTicks(2);
    d = await read(e);

    // Ingesta: solo los 2 leads válidos; y la fuente se consulta una vez (cada 60 min), no en cada tick
    expect(d.leads.map((l) => l.company).sort()).toEqual(["Clínica Dental Webhook", "Fisio Webhook"]);
    expect(calls.filter((c) => c.path === "/leads")).toHaveLength(1);
    expect(calls.find((c) => c.path === "/leads")!.auth).toBe("Bearer tok-123");

    // Enriquecimiento aplicado y email enviado con su payload
    expect(d.leads.every((l) => l.contact === "Laura Webhook")).toBe(true);
    const emails = calls.filter((c) => c.path === "/email");
    expect(emails.length).toBe(2);
    expect(emails[0]!.body).toMatchObject({ channel: "email", to: expect.stringMatching(/@/), subject: expect.any(String), body: expect.stringContaining("15 minutos") });

    // Sin seguimientos: en modo real se esperan 72 h, no 8 ticks
    await e.runTicks(15);
    expect(calls.filter((c) => c.path === "/email")).toHaveLength(2);

    // Respuesta real por webhook -> llamada en cola -> resultado por webhook -> agenda -> CRM
    const lead = (await read(e)).leads.find((l) => l.company === "Clínica Dental Webhook")!;
    await e.externalEvent({ type: "reply", email: "info@dentalwebhook.es", positive: true });
    await e.runTicks(1);
    expect(calls.filter((c) => c.path === "/voice")).toHaveLength(1);
    expect((await read(e)).leads.find((l) => l.id === lead.id)!.metadata.callQueued).toBe(true);
    await e.runTicks(2);
    expect(calls.filter((c) => c.path === "/voice")).toHaveLength(1); // en cola: no se vuelve a llamar
    await e.externalEvent({ type: "call", leadId: lead.id, outcome: "interested" });
    await e.runTicks(1);
    d = await read(e);
    const l = d.leads.find((x) => x.id === lead.id)!;
    expect(l.stage).toBe("meeting");
    expect(l.metadata.meetingAt).toBe("2026-12-01T10:00:00.000Z");
    expect(calls.some((c) => c.path === "/crm" && c.body.event === "meeting_booked")).toBe(true);
    expect(d.events.filter((x) => x.type === "error")).toEqual([]);
  });

  it("si un webhook falla, se registra el error y el motor sigue", async () => {
    failEnrich = true;
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(2), mode: "live" });
    await e.store.mutate((d) => { d.sources = [{ id: "n8n2", name: "n8n", active: true, quality: 0.9, leads: 0, sent: 0, bounces: 0, openedTick: 0 }]; });
    await e.runTicks(3);
    const d = await read(e);
    failEnrich = false;
    expect(d.events.some((x) => x.type === "error" && /500/.test(x.message))).toBe(true);
    expect(d.agents.find((a) => a.id === "enricher")!.metrics.errorsTotal).toBeGreaterThan(0);
    expect(d.leads.every((l) => l.stage === "sourced" && l.lockedBy === null || l.lockUntilTick !== null)).toBe(true);
    expect(d.counters.tick).toBe(3);
  });
});

describe("horario de llamadas (modo real)", () => {
  it("solo de lunes a viernes de 9 a 19 en Madrid; en simulación siempre", async () => {
    const { businessHours } = await import("@/agents/behaviors");
    const at = (iso: string) => businessHours({ mode: "live", now: iso });
    expect(at("2026-12-01T10:00:00Z")).toBe(true);   // martes 11:00 Madrid
    expect(at("2026-12-01T07:30:00Z")).toBe(false);  // martes 8:30 Madrid
    expect(at("2026-12-01T18:30:00Z")).toBe(false);  // martes 19:30 Madrid
    expect(at("2026-11-29T10:00:00Z")).toBe(false);  // domingo
    expect(businessHours({ mode: "simulation", now: "2026-11-29T03:00:00Z" })).toBe(true);
  });
});

describe("Claude (SDK real con fetch simulado)", () => {
  it("envía modelo, salida estructurada, esfuerzo y fallback, y calcula el coste", async () => {
    let sent: { url: string; body: Record<string, unknown>; headers: Headers } | null = null;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent = { url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) };
      return new Response(JSON.stringify({
        id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5",
        content: [{ type: "text", text: JSON.stringify({ answer: "Hola desde Claude" }) }],
        stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200 },
      }), { status: 200, headers: { "content-type": "application/json", "request-id": "req_1" } });
    }) as typeof fetch;
    const client = new Anthropic({ apiKey: "test", fetch: fakeFetch, maxRetries: 0 });
    const llm = new AnthropicLlm("claude-opus-5-5", client);
    const r = await llm.complete({ system: "S", prompt: "P", schema: z.object({ answer: z.string() }), schemaName: "AgentReply", effort: "low" });
    expect(r.output).toEqual({ answer: "Hola desde Claude" });
    expect(r.tokens).toBe(1200);
    expect(r.costUsd).toBeCloseTo((1000 * 4 + 200 * 20) / 1e6, 8);
    const s = sent!;
    expect(s.url).toContain("/v1/messages");
    expect(s.body.model).toBe("claude-opus-5-5");
    expect(s.body.fallbacks).toBe("default");
    expect((s.body.output_config as { effort: string; format: { type: string } }).effort).toBe("low");
    expect((s.body.output_config as { format: { type: string } }).format.type).toBe("json_schema");
    expect(s.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
  });

  it("un rechazo de seguridad se convierte en error claro", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({
      id: "msg_2", type: "message", role: "assistant", model: "claude-opus-5-5", content: [],
      stop_reason: "refusal", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    const llm = new AnthropicLlm("claude-opus-5-5", new Anthropic({ apiKey: "t", fetch: fakeFetch, maxRetries: 0 }));
    await expect(llm.complete({ system: "S", prompt: "P", schema: z.object({ answer: z.string() }), schemaName: "AgentReply" })).rejects.toThrow(/rechazó/);
  });
});
