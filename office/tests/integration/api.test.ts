import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Decision, OfficeSnapshot, SharedBrainEntry } from "@/domain/types";

import { startServer, type TestServer } from "./server";

let s: TestServer;
beforeAll(async () => { s = await startServer(); });
afterAll(async () => { await s?.stop(); });

const json = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

describe("acceso", () => {
  it("sin sesión: 401 en la API y la app redirige a /login", async () => {
    expect((await fetch(`${s.url}/api/state`)).status).toBe(401);
    const r = await fetch(`${s.url}/app`, { redirect: "manual" });
    expect(r.status).toBe(307);
    expect(r.headers.get("location")).toContain("/login?next=%2Fapp");
  });
  it("cookie inválida o manipulada: 401 (nunca 500)", async () => {
    for (const c of ["sid=", "sid=x", `sid=${"a".repeat(500)}`, "otra=1"]) {
      expect((await fetch(`${s.url}/api/state`, { headers: { cookie: c } })).status).toBe(401);
    }
  });
  it("la web pública, el login y el registro cargan", async () => {
    for (const p of ["/", "/pricing", "/login", "/signup", "/legal/terminos", "/legal/privacidad"]) {
      expect((await fetch(`${s.url}${p}`)).status, p).toBe(200);
    }
  });
  it("la app carga con sesión", async () => {
    const r = await s.api("/app");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("platform-bar");
  });
  it("cookie de sesión: HttpOnly y SameSite", async () => {
    const r = await fetch(`${s.url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: s.url }, body: JSON.stringify({ email: s.email, password: s.password }) });
    const c = r.headers.getSetCookie().find((x) => x.startsWith("sid="))!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=lax/i);
  });
  it("cabeceras de seguridad", async () => {
    const r = await fetch(`${s.url}/`);
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-powered-by")).toBeNull();
  });
});

describe("motor y estado", () => {
  it("estado inicial coherente", async () => {
    const st = await json<OfficeSnapshot & { running: boolean }>(await s.api("/api/state"));
    expect(st.agents).toHaveLength(20);
    expect(st.zones.map((z) => z.id)).toEqual(["command", "leadgen", "outreach", "calling"]);
    expect(st.mode).toBe("simulation");
    expect(st.connectors.every((c) => c.mode === "mock")).toBe(true);
    expect(st.economics.unit).toMatchObject({ clients: 0, mrrEur: 0 });
    expect(st.economics.bottleneck.constraint).toBe("datos");
  });
  it("ticks: válidos avanzan, inválidos dan 400", async () => {
    expect((await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 120 } })).status).toBe(200);
    expect((await json<OfficeSnapshot>(await s.api("/api/state"))).metrics.tick).toBe(120);
    expect((await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 501 } })).status).toBe(400);
    expect((await s.api("/api/engine", { method: "POST", json: { action: "volar" } })).status).toBe(400);
    expect((await s.api("/api/engine", { method: "POST", body: "no es json", headers: { "content-type": "application/json" } })).status).toBe(400);
  });
  it("política: cambios válidos se aplican; claves desconocidas o valores fuera de rango dan 400", async () => {
    const r = await s.api("/api/policy", { method: "PATCH", json: { dailySendCap: 123, thresholds: { bounceRatePct: 5 }, timing: { followupAfterHours: 48 } } });
    expect(r.status).toBe(200);
    const p = await json<OfficeSnapshot["policy"]>(r);
    expect(p.dailySendCap).toBe(123);
    expect(p.thresholds.bounceRatePct).toBe(5);
    expect(p.thresholds.spamRatePct).toBe(0.5); // no se pierde el resto
    expect(p.timing.followupAfterHours).toBe(48);
    expect(p.timing.callRetryAfterHours).toBe(24);
    expect((await s.api("/api/policy", { method: "PATCH", json: { hacker: true } })).status).toBe(400);
    expect((await s.api("/api/policy", { method: "PATCH", json: { tickMs: 1 } })).status).toBe(400);
  });
  it("Auto-Pilot arranca y para el bucle", async () => {
    await s.api("/api/policy", { method: "PATCH", json: { tickMs: 250 } });
    const t0 = (await json<OfficeSnapshot>(await s.api("/api/state"))).metrics.tick;
    expect((await json<{ running: boolean }>(await s.api("/api/engine", { method: "POST", json: { action: "start" } }))).running).toBe(true);
    await new Promise((r) => setTimeout(r, 1600));
    const st = await json<OfficeSnapshot & { running: boolean }>(await s.api("/api/state"));
    expect(st.metrics.tick).toBeGreaterThan(t0 + 2);
    expect(st.policy.autopilot).toBe(true);
    await s.api("/api/engine", { method: "POST", json: { action: "stop" } });
    const t1 = (await json<OfficeSnapshot>(await s.api("/api/state"))).metrics.tick;
    await new Promise((r) => setTimeout(r, 800));
    expect((await json<OfficeSnapshot>(await s.api("/api/state"))).metrics.tick).toBeLessThanOrEqual(t1 + 1);
  });
});

describe("stream en tiempo real (SSE)", () => {
  it("envía la instantánea inicial y otra tras cada tick", async () => {
    const ctrl = new AbortController();
    const r = await s.api("/api/stream", { signal: ctrl.signal });
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const nextMessage = async (): Promise<OfficeSnapshot> => {
      while (!buf.includes("\n\n")) { const { value } = await reader.read(); buf += dec.decode(value); }
      const [msg, ...rest] = buf.split("\n\n");
      buf = rest.join("\n\n");
      return msg!.startsWith(": ping") ? nextMessage() : JSON.parse(msg!.replace(/^data: /, "")) as OfficeSnapshot;
    };
    const first = await nextMessage();
    await s.api("/api/engine", { method: "POST", json: { action: "tick" } });
    const second = await nextMessage();
    expect(second.metrics.tick).toBe(first.metrics.tick + 1);
    ctrl.abort();
  });
});

describe("agentes", () => {
  it("ficha, 404 y pausa/reanudación", async () => {
    const a = await json<{ agent: { id: string }; rules: SharedBrainEntry[]; events: unknown[] }>(await s.api("/api/agents/sequencer"));
    expect(a.agent.id).toBe("sequencer");
    expect(a.rules.length).toBeGreaterThan(0);
    expect((await s.api("/api/agents/no-existe")).status).toBe(404);
    expect((await s.api("/api/agents/caller", { method: "POST", json: { action: "pause", reason: "test" } })).status).toBe(200);
    expect((await json<{ agent: { status: string; pausedReason: string } }>(await s.api("/api/agents/caller"))).agent).toMatchObject({ status: "paused", pausedReason: "test" });
    await s.api("/api/agents/caller", { method: "POST", json: { action: "resume" } });
    expect((await json<{ agent: { status: string } }>(await s.api("/api/agents/caller"))).agent.status).not.toBe("paused");
    expect((await s.api("/api/agents/caller", { method: "POST", json: { action: "bailar" } })).status).toBe(400);
  });
  it("chat con regla permanente", async () => {
    const r = await s.api("/api/agents/copywriter/command", { method: "POST", json: { message: "Asuntos de máximo 5 palabras", saveAsRule: true } });
    expect(r.status).toBe(200);
    expect((await json<{ answer: string }>(r)).answer.length).toBeGreaterThan(0);
    const a = await json<{ rules: SharedBrainEntry[] }>(await s.api("/api/agents/copywriter"));
    expect(a.rules.some((x) => x.content === "Asuntos de máximo 5 palabras")).toBe(true);
    expect((await s.api("/api/agents/copywriter/command", { method: "POST", json: { message: "" } })).status).toBe(400);
  });
});

describe("Shared Brain", () => {
  it("crear, editar, desactivar, borrar y validar", async () => {
    const created = await json<SharedBrainEntry>(await s.api("/api/brain", { method: "POST", json: { category: "script", title: "Objeción: «Lo pensaré»", content: "Ofrecer resumen", priority: 4, scope: ["objection_handler"], tags: ["objecion"] } }));
    expect(created.id).toBeTruthy();
    const edited = await json<SharedBrainEntry>(await s.api(`/api/brain/${created.id}`, { method: "PATCH", json: { content: "Resumen de 3 líneas", active: false } }));
    expect(edited).toMatchObject({ content: "Resumen de 3 líneas", active: false, scope: ["objection_handler"] });
    expect((await s.api(`/api/brain/${created.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await s.api(`/api/brain/${created.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await s.api("/api/brain", { method: "POST", json: { category: "magia", title: "x", content: "y" } })).status).toBe(400);
    expect((await s.api("/api/brain", { method: "POST", json: { category: "rule", title: "", content: "y" } })).status).toBe(400);
  });
});

describe("decisiones", () => {
  it("resolver, doble resolución (409), opción y decisión inexistentes", async () => {
    await s.api("/api/policy", { method: "PATCH", json: { autoResolveMaxRisk: "none" } });
    let pending: Decision | undefined;
    for (let i = 0; i < 8 && !pending; i++) {
      await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 150 } });
      pending = (await json<OfficeSnapshot>(await s.api("/api/state"))).decisions.find((x) => x.status === "pending");
    }
    expect(pending, "debería haber alguna decisión tras varios cientos de ticks").toBeDefined();
    const id = encodeURIComponent(pending!.id);
    expect((await s.api(`/api/decisions/${id}`, { method: "POST", json: { optionId: "no-existe" } })).status).toBe(409);
    expect((await s.api(`/api/decisions/${id}`, { method: "POST", json: { optionId: pending!.options[0]!.id, note: "ok" } })).status).toBe(200);
    expect((await s.api(`/api/decisions/${id}`, { method: "POST", json: { optionId: pending!.options[0]!.id } })).status).toBe(409);
    expect((await s.api(`/api/decisions/dec_inexistente`, { method: "POST", json: { optionId: "a" } })).status).toBe(404);
    const after = await json<OfficeSnapshot>(await s.api("/api/state"));
    expect(after.decisions.find((x) => x.id === pending!.id)?.resolution).toMatchObject({ by: "human", note: "ok" });
  });
});

describe("Lead Vault", () => {
  it("lista, filtra, pagina y muestra el detalle", async () => {
    const all = await json<{ total: number; items: { id: string; stage: string }[] }>(await s.api("/api/leads?limit=10"));
    expect(all.items.length).toBeLessThanOrEqual(10);
    expect(all.total).toBeGreaterThan(10);
    const q = await json<{ items: { stage: string }[] }>(await s.api("/api/leads?stage=qualified&limit=200"));
    expect(q.items.every((l) => l.stage === "qualified")).toBe(true);
    const page2 = await json<{ items: { id: string }[] }>(await s.api("/api/leads?limit=10&offset=10"));
    expect(page2.items.map((x) => x.id)).not.toEqual(all.items.map((x) => x.id));
    const detail = await json<{ lead: { id: string; history: unknown[] } }>(await s.api(`/api/leads/${all.items[0]!.id}`));
    expect(detail.lead.history.length).toBeGreaterThan(0);
    expect((await s.api("/api/leads/no-existe")).status).toBe(404);
  });
});

describe("webhooks del espacio", () => {
  const hook = (p: string, body: unknown, secret?: string) => fetch(`${s.url}/api/webhooks/${s.workspaceId}/${p}`, {
    method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-webhook-secret": secret } : {}) }, body: JSON.stringify(body),
  });
  it("exigen el secreto del espacio (no basta la sesión)", async () => {
    const body = { source: "n8n", leads: [{ company: "Webhook SL", email: "info@webhooksl.es" }] };
    expect((await hook("leads", body)).status).toBe(401);
    expect((await hook("leads", body, "malo")).status).toBe(401);
    expect((await s.api(`/api/webhooks/${s.workspaceId}/leads`, { method: "POST", json: body })).status).toBe(401);
    const ok = await hook("leads", body, s.webhookSecret);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ created: 1, duplicates: 0 });
    expect(await (await hook("leads", body, s.webhookSecret)).json()).toEqual({ created: 0, duplicates: 1 });
  });
  it("validan el cuerpo y registran desenlaces", async () => {
    expect((await hook("leads", { source: "x", leads: [] }, s.webhookSecret)).status).toBe(400);
    expect((await hook("events", { type: "reply" }, s.webhookSecret)).status).toBe(400); // sin leadId/email
    expect((await hook("events", { type: "unsubscribe", email: "nadie@no.es" }, s.webhookSecret)).status).toBe(404);
    expect((await hook("events", { type: "unsubscribe", email: "info@webhooksl.es" }, s.webhookSecret)).status).toBe(200);
    const leads = await json<{ items: { email: string; stage: string }[] }>(await s.api("/api/leads?q=webhooksl"));
    expect(leads.items[0]).toMatchObject({ email: "info@webhooksl.es", stage: "unsubscribed" });
  });
  it("el secreto de un espacio no sirve en otro; rotarlo invalida el anterior", async () => {
    const other = await s.signup();
    const r = await fetch(`${s.url}/api/webhooks/${other.workspaceId}/leads`, { method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": s.webhookSecret }, body: JSON.stringify({ source: "x", leads: [{ company: "A" }] }) });
    expect(r.status).toBe(401);
    const rot = await json<{ secret: string }>(await s.api("/api/workspace/webhook-secret", { method: "POST" }));
    expect((await hook("events", { type: "unsubscribe", email: "info@webhooksl.es" }, s.webhookSecret)).status).toBe(401);
    expect((await hook("events", { type: "unsubscribe", email: "info@webhooksl.es" }, rot.secret)).status).toBe(200);
    s.webhookSecret = rot.secret;
  });
});

describe("Jarvis", () => {
  it("briefing, conversación, acciones y propuestas con confirmación", async () => {
    const g = await json<{ mode: string; briefing: string; messages: unknown[] }>(await s.api("/api/jarvis"));
    expect(g.mode).toBe("mock");
    expect(g.briefing).toMatch(/^Tick \d+/);
    const r1 = await json<{ reply: string; actions: { tool: string }[] }>(await s.api("/api/jarvis", { method: "POST", json: { message: "lanza 10 ciclos" } }));
    expect(r1.actions[0]!.tool).toBe("ejecutar_ciclos");
    const r2 = await json<{ proposals: { id: string }[] }>(await s.api("/api/jarvis", { method: "POST", json: { message: "sube la cuota diaria a 777" } }));
    expect(r2.proposals).toHaveLength(1);
    const st = await json<OfficeSnapshot>(await s.api("/api/state"));
    expect(st.jarvis.proposals.map((p) => p.id)).toContain(r2.proposals[0]!.id);
    expect(st.policy.dailySendCap).not.toBe(777);
    expect((await s.api(`/api/jarvis/proposals/${r2.proposals[0]!.id}`, { method: "POST", json: { approve: true } })).status).toBe(200);
    expect((await json<OfficeSnapshot>(await s.api("/api/state"))).policy.dailySendCap).toBe(777);
    expect((await s.api(`/api/jarvis/proposals/${r2.proposals[0]!.id}`, { method: "POST", json: { approve: true } })).status).toBe(409);
    expect((await s.api(`/api/jarvis/proposals/no-existe`, { method: "POST", json: { approve: true } })).status).toBe(404);
    expect((await s.api("/api/jarvis", { method: "POST", json: { message: "" } })).status).toBe(400);
    expect((await fetch(`${s.url}/api/jarvis`)).status).toBe(401); // exige sesión
  });
});

describe("campaña Asturias y modo «llamas tú»", () => {
  it("se aplica con firma real, entrega interesados con ficha y la persona los gestiona", async () => {
    const list = await json<{ presets: { id: string; municipalities: number }[]; regions: { key: string }[]; sectors: { key: string }[] }>(await s.api("/api/workspace/campaign"));
    expect(list.presets.some((c) => c.id === "asturias-oficinas-virtuales")).toBe(true);
    expect(list.presets.some((c) => c.id === "espana")).toBe(true);
    expect(list.regions).toHaveLength(19);
    const preset = "asturias-oficinas-virtuales";
    // La firma con marcadores sin rellenar se rechaza (hay que identificarse)
    expect((await s.api("/api/workspace/campaign", { method: "POST", json: { preset, signature: "Un saludo,\n[Tu nombre] · [Tu empresa]" } })).status).toBe(400);
    expect((await s.api("/api/workspace/campaign", { method: "POST", json: { preset: "no-existe", signature: "Marta · Asturias IA · 600000000" } })).status).toBe(404);
    expect((await s.api("/api/workspace/campaign", { method: "POST", json: { preset, signature: "Marta · Asturias IA · 600000000", dailySendCap: 30 } })).status).toBe(200);

    for (let i = 0; i < 5; i++) expect((await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 100 } })).status).toBe(200);
    const st = await json<OfficeSnapshot>(await s.api("/api/state"));
    expect(st.campaign?.id).toBe(preset);
    expect(st.policy.handoff.enabled).toBe(true);
    expect(st.agents.find((a) => a.id === "caller")?.pausedBy).toBe("human");

    const items = await json<{ leadId: string; company: string; status: string; brief: { callScript: string[] } }[]>(await s.api("/api/handoff"));
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.brief.callScript.length).toBeGreaterThan(0);
    const id = items[0]!.leadId;
    expect((await s.api(`/api/handoff/${encodeURIComponent(id)}`, { method: "PATCH", json: { status: "visit", visitAt: "2027-01-12T10:00:00.000Z", note: "Visita en su clínica" } })).status).toBe(200);
    expect((await s.api(`/api/handoff/${encodeURIComponent(id)}`, { method: "PATCH", json: { status: "volando" } })).status).toBe(400);
    expect((await s.api("/api/handoff/no-existe", { method: "PATCH", json: { status: "won" } })).status).toBe(404);
    const after = await json<{ leadId: string; status: string; visitAt: string | null }[]>(await s.api("/api/handoff"));
    expect(after.find((h) => h.leadId === id)).toMatchObject({ status: "visit", visitAt: "2027-01-12T10:00:00.000Z" });
  });

  it("campaña España por comunidades y sectores; email en frío solo con la autorización expresa", async () => {
    const sig = "Marta · labs24k · 600000000";
    expect((await s.api("/api/workspace/campaign", { method: "POST", json: { preset: "espana", regions: ["narnia"], signature: sig } })).status).toBe(400);
    const r = await s.api("/api/workspace/campaign", { method: "POST", json: { preset: "espana", regions: ["madrid", "galicia"], sectors: ["asesorias"], signature: sig } });
    expect(r.status).toBe(200);
    const body = await json<{ ok: boolean; campaign: { id: string; municipalities: number; sectors: number } }>(r);
    expect(body.campaign.id).toBe("espana-oficinas-virtuales:galicia+madrid:asesorias");
    expect(body.campaign.sectors).toBe(1);
    expect((await json<OfficeSnapshot>(await s.api("/api/state"))).campaign?.id).toBe(body.campaign.id);

    const c0 = await json<{ rules: { country: string; coldEmail: string }[]; compliance: { country: string; coldEmailAck: Record<string, unknown> } }>(await s.api("/api/workspace/compliance"));
    expect(c0.rules.find((r) => r.country === "ES")!.coldEmail).toBe("consent");
    expect(c0.compliance.coldEmailAck.ES).toBeUndefined();
    // Sin la frase exacta no se autoriza; en países donde ya está permitido no hace falta
    expect((await s.api("/api/workspace/compliance", { method: "POST", json: { country: "ES", coldEmailAck: true, confirm: "vale" } })).status).toBe(400);
    expect((await s.api("/api/workspace/compliance", { method: "POST", json: { country: "FR", coldEmailAck: true, confirm: "ASUMO LA RESPONSABILIDAD" } })).status).toBe(400);
    expect((await s.api("/api/workspace/compliance", { method: "POST", json: { country: "ES", coldEmailAck: true, confirm: "ASUMO LA RESPONSABILIDAD" } })).status).toBe(200);
    const c1 = await json<typeof c0>(await s.api("/api/workspace/compliance"));
    expect(c1.compliance.coldEmailAck.ES).toBeDefined();
    expect((await s.api("/api/workspace/compliance", { method: "POST", json: { country: "ES", coldEmailAck: false } })).status).toBe(200);
    expect((await json<typeof c0>(await s.api("/api/workspace/compliance"))).compliance.coldEmailAck.ES).toBeUndefined();
  });
});

describe("persistencia y reinicio", () => {
  it("el estado sobrevive a reiniciar el servidor; reset lo devuelve a cero", async () => {
    const before = await json<OfficeSnapshot>(await s.api("/api/state"));
    await s.stop();
    s = await startServer({ dataDir: s.dataDir, account: { email: s.email, password: s.password } });
    const after = await json<OfficeSnapshot>(await s.api("/api/state"));
    expect(after.metrics.tick).toBe(before.metrics.tick);
    expect(after.metrics.leadsTotal).toBe(before.metrics.leadsTotal);
    expect((await s.api("/api/engine", { method: "POST", json: { action: "reset" } })).status).toBe(200);
    const fresh = await json<OfficeSnapshot>(await s.api("/api/state"));
    expect(fresh.metrics.tick).toBe(0);
    expect(fresh.metrics.leadsTotal).toBe(0);
  });
});
