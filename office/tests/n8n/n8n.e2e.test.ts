// Plantillas de n8n de extremo a extremo: n8n REAL (Docker) con las plantillas importadas y activadas,
// proveedores falsos (Resend, Google Places, Apify, Hunter, Cal.com, Vapi) y la plataforma real.
// Ejecutar: npm run test:n8n  (requiere Docker y la imagen n8nio/n8n).
import { execFileSync, execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WebhookCalendar, WebhookEnrichment, WebhookLeadSource, WebhookMessaging, WebhookVoice } from "@/connectors/live";
import type { Lead, OfficeSnapshot } from "@/domain/types";

import { startServer, type TestServer } from "../integration/server";

const IMAGE = process.env.N8N_IMAGE ?? "n8nio/n8n:2.48.4";
const N8N_PORT = 5690; // 5679 lo usa el broker interno de tareas de n8n
const N8N = `http://127.0.0.1:${N8N_PORT}`;
const TOKEN = "tok-e2e-123";
const CONTAINER = "labs24k-n8n-e2e";
const TEMPLATES = path.resolve(process.cwd(), "..", "n8n", "plantillas");

const docker = (args: string[], opts: { timeout?: number } = {}) => execFileSync("docker", args, { encoding: "utf8", timeout: opts.timeout ?? 120_000, stdio: ["ignore", "pipe", "pipe"] });
const hasDocker = (() => { try { execSync("docker info", { stdio: "ignore", timeout: 15_000 }); return true; } catch { return false; } })();

// ------------------------------------------------------------------ proveedores falsos
interface Call { method: string; path: string; headers: Record<string, unknown>; body: unknown; query: string }
const calls: Call[] = [];
let fake: Server;
let FAKE = "";

function startFake(): Promise<void> {
  fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const u = new URL(req.url ?? "/", "http://x");
      const body = raw ? JSON.parse(raw) : null;
      calls.push({ method: req.method ?? "", path: u.pathname, headers: req.headers, body, query: u.search });
      const send = (code: number, data: unknown) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(data)); };
      const p = u.pathname;
      if (p === "/emails") return req.headers.authorization === "Bearer re_fake" ? send(200, { id: "em_123" }) : send(401, { message: "bad key" });
      if (p === "/v1/places:searchText" && /Asturias/.test((body as { textQuery: string }).textQuery)) {
        const q = body as { textQuery: string; pageToken?: string };
        // Las veterinarias tienen segunda página: el flujo debe pedirla con pageToken antes de cambiar de municipio
        const more = q.textQuery.startsWith("clínica veterinaria") && !q.pageToken;
        return send(200, { places: [{ displayName: { text: `Negocio ${q.textQuery}${q.pageToken ? " p2" : ""}` }, websiteUri: "https://asturias.example" }], ...(more ? { nextPageToken: "pagina-2" } : {}) });
      }
      if (p === "/v1/places:searchText") return send(200, { places: [
        { displayName: { text: "Clínica Dental Sol" }, internationalPhoneNumber: "+34 910 000 001", websiteUri: "https://dentalsol.example", addressComponents: [{ longText: "Madrid", types: ["locality"] }] },
        { displayName: { text: "Sonrisas Centro" }, nationalPhoneNumber: "910 000 002", websiteUri: "https://sonrisas.example", addressComponents: [{ longText: "Madrid", types: ["locality"] }] },
      ] });
      if (p.startsWith("/v2/acts/")) return send(201, [{ title: "Dental Apify", phone: "+34 911 111 111", website: "https://apify-dental.example", city: "Madrid", emails: ["hola@apify-dental.example"] }]);
      if (p === "/v2/domain-search") return send(200, { data: { emails: [{ value: "direccion@dentalsol.example", first_name: "Marta", last_name: "Gil", position: "Directora", confidence: 95 }] } });
      if (p === "/v2/slots") return send(200, { status: "success", data: { "2026-12-02": [{ start: "2026-12-02T10:00:00.000+01:00" }, { start: "2026-12-02T11:00:00.000+01:00" }] } });
      if (p === "/v2/bookings") return send(201, { status: "success", data: { uid: "bk_1", start: (body as { start: string }).start } });
      if (p === "/call") return send(201, { id: "call_789" });
      // Webs de empresa para el enriquecimiento en cascada: «localhost» no publica emails; 127.0.0.1 sí, en /contacto
      if (req.method === "GET" && ["/", "/contacto", "/contact", "/aviso-legal"].includes(p)) {
        res.setHeader("content-type", "text/html; charset=utf-8");
        const empty = (req.headers.host ?? "").startsWith("localhost");
        if (empty || p !== "/contacto") return res.end("<html><body><h1>Clínica</h1><a href='/contacto'>Contacto</a><img src='logo@2x.png'></body></html>");
        return res.end("<html><body><p>Escríbenos: <a href='mailto:marta.gil@dentalsol.example'>Marta</a> o info&#64;dentalsol.example</p><a href='tel:+34 910 000 001'>Llamar</a></body></html>");
      }
      return send(404, { error: "no simulado" });
    });
  });
  return new Promise((r) => fake.listen(0, "127.0.0.1", () => { FAKE = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`; r(); }));
}

// ------------------------------------------------------------------ preparación de las plantillas (como haría el cliente)
function configure(platform: TestServer, dir: string) {
  for (const f of readdirSync(TEMPLATES).filter((x) => x.endsWith(".json") && x !== "asturias-campana.json")) {
    const wf = JSON.parse(readFileSync(path.join(TEMPLATES, f), "utf8"));
    const node = wf.nodes.find((n: { name: string }) => n.name === "Procesar");
    let js: string = node.parameters.jsCode;
    const inbound = f.startsWith("events-") || f === "voice-vapi-result.json";
    if (!inbound) js = js.replace("TOKEN: '',", `TOKEN: '${TOKEN}',`);
    js = js.replace(/BASE_URL: '[^']*'/, `BASE_URL: '${FAKE}'`)
      .replace(/RESEND_API_KEY: '[^']*'/, "RESEND_API_KEY: 're_fake'")
      .replace(/PLATFORM_EVENTS_URL: '[^']*'/, `PLATFORM_EVENTS_URL: '${platform.url}/api/webhooks/${platform.workspaceId}/events'`)
      .replace(/PLATFORM_SECRET: '[^']*'/, `PLATFORM_SECRET: '${platform.webhookSecret}'`)
      .replace("ALLOW_PRIVATE_SITES: false", "ALLOW_PRIVATE_SITES: true")
      .replace(/HUNTER_URL: '[^']*'/, `HUNTER_URL: '${FAKE}'`)
      .replace("HUNTER_API_KEY: '',", "HUNTER_API_KEY: 'hk_fake',");
    node.parameters.jsCode = js;
    writeFileSync(path.join(dir, f), JSON.stringify(wf));
  }
}

const hook = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${N8N}/webhook/${p}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

let s: TestServer;

beforeAll(async () => {
  if (!hasDocker) return;
  await startFake();
  s = await startServer({ kind: "live", env: { ALLOW_HTTP_WEBHOOKS: "1", ALLOW_PRIVATE_WEBHOOKS: "1" } });
  const work = mkdtempSync(path.join(tmpdir(), "n8n-e2e-"));
  const files = path.join(work, "files");
  const home = path.join(work, "home");
  mkdirSync(files); mkdirSync(home);
  chmodSync(work, 0o777); chmodSync(files, 0o777); chmodSync(home, 0o777);
  configure(s, files);
  try { docker(["rm", "-f", CONTAINER]); } catch { /* no existía */ }
  const base = ["run", "--rm", "--network", "host", "-v", `${home}:/home/node/.n8n`, "-v", `${files}:/files`, "-e", "N8N_DIAGNOSTICS_ENABLED=false"];
  docker([...base, IMAGE, "import:workflow", "--separate", "--input=/files"], { timeout: 180_000 });
  for (const f of readdirSync(files)) {
    const id = JSON.parse(readFileSync(path.join(files, f), "utf8")).id;
    docker([...base, IMAGE, "publish:workflow", `--id=${id}`], { timeout: 180_000 });
  }
  docker(["run", "-d", "--name", CONTAINER, "--network", "host", "-v", `${home}:/home/node/.n8n`,
    "-e", `N8N_PORT=${N8N_PORT}`, "-e", "N8N_LISTEN_ADDRESS=0.0.0.0", "-e", "N8N_DIAGNOSTICS_ENABLED=false", "-e", "N8N_SECURE_COOKIE=false", IMAGE, "start"]);
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${N8N}/healthz`)).ok) break; } catch { /* arrancando */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  // Los webhooks de producción tardan un instante en registrarse tras el arranque
  for (let i = 0; i < 60; i++) {
    const r = await hook("labs24k-email", {}, { "x-connection-test": "1", authorization: `Bearer ${TOKEN}` }).catch(() => null);
    if (r?.ok) break;
    await new Promise((r2) => setTimeout(r2, 1000));
  }
}, 600_000);

afterAll(async () => {
  if (!hasDocker) return;
  try { console.log(docker(["logs", "--tail", "40", CONTAINER])); } catch { /* sin logs */ }
  try { docker(["rm", "-f", CONTAINER]); } catch { /* ya parado */ }
  await s?.stop();
  fake?.close();
});

const lead = (over: Partial<Lead> = {}): Lead => ({
  id: "lead_e2e_1", company: "Clínica Dental Sol", contact: "Marta Gil", email: "direccion@dentalsol.example", phone: "+34 910 000 001",
  sector: "clínica dental", city: "Madrid", employees: 12, channel: "email", stage: "qualified", score: 80, source: "google-places",
  variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null, lockedBy: null, lockUntilTick: null, history: [],
  metadata: { website: "https://dentalsol.example" }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
});

describe.skipIf(!hasDocker)("plantillas de n8n (n8n real + proveedores falsos + plataforma real)", () => {
  it("todas las plantillas se importan y responden a la prueba de conexión sin llamar al proveedor", async () => {
    const before = calls.length;
    for (const p of ["labs24k-email", "labs24k-leads", "labs24k-leads-apify", "labs24k-enrich", "labs24k-calendar", "labs24k-voice"]) {
      const r = await hook(p, { test: true }, { authorization: `Bearer ${TOKEN}`, "x-connection-test": "1" });
      expect(r.status, p).toBe(200);
      expect(await r.json(), p).toMatchObject({ ok: true, test: true });
    }
    expect(calls.length).toBe(before);
  });

  it("sin el token de salida correcto responden 401", async () => {
    for (const p of ["labs24k-email", "labs24k-leads", "labs24k-calendar", "labs24k-voice"]) {
      expect((await hook(p, { to: "a@b.es", body: "x" }, { authorization: "Bearer malo" })).status, p).toBe(401);
    }
  });

  it("la plataforma conecta los canales con las URLs de n8n y el botón «Probar» funciona", async () => {
    const urls = { leadsWebhookUrl: `${N8N}/webhook/labs24k-leads`, emailWebhookUrl: `${N8N}/webhook/labs24k-email`, calendarWebhookUrl: `${N8N}/webhook/labs24k-calendar`,
      enrichWebhookUrl: `${N8N}/webhook/labs24k-enrich`, voiceWebhookUrl: `${N8N}/webhook/labs24k-voice`, outboundToken: TOKEN };
    expect((await s.api("/api/workspace/connections", { method: "PUT", json: urls })).status).toBe(200);
    for (const c of ["leads", "email", "calendar", "enrichment", "voice"]) {
      const r = await (await s.api("/api/workspace/connections/test", { method: "POST", json: { connector: c } })).json() as { ok: boolean; error?: string };
      expect(r, c).toMatchObject({ ok: true });
    }
  });

  it("fuente de leads + enriquecimiento: la plataforma trae negocios reales del proveedor y completa el email", async () => {
    await s.api("/api/workspace", { method: "PATCH", json: { profile: { leadSources: ["google-places"] } } });
    await s.api("/api/workspace/connections", { method: "PUT", json: { leadsWebhookUrl: `${N8N}/webhook/labs24k-leads` } }); // refresca fuentes
    for (let i = 0; i < 12; i++) await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 1 } });
    const st = await (await s.api("/api/state")).json() as OfficeSnapshot;
    const leads = await (await s.api("/api/leads?q=dental")).json() as { items: { company: string; email: string | null; source: string }[] };
    expect(leads.items.map((l) => l.company)).toContain("Clínica Dental Sol");
    expect(st.sources.map((x) => x.id)).toContain("google-places");
    const places = calls.find((c) => c.path === "/v1/places:searchText")!;
    expect(places.headers["x-goog-api-key"]).toBeTruthy();
    expect((places.body as { textQuery: string }).textQuery).toBe("clínica dental en Madrid");
    // El Enriquecedor llama a Hunter vía n8n y guarda el email encontrado
    expect(calls.some((c) => c.path === "/v2/domain-search" && c.query.includes("domain=dentalsol.example"))).toBe(true);
    expect(leads.items.find((l) => l.company === "Clínica Dental Sol")!.email).toBe("direccion@dentalsol.example");
  });

  it("campaña Asturias: rota municipios, búsquedas y páginas sin repetir (estado guardado en n8n)", async () => {
    const src = new WebhookLeadSource(`${N8N}/webhook/labs24k-leads-asturias`, TOKEN);
    const queries = async (source: string, n: number) => {
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        const r = await src.fetch(source, 5);
        expect(r.leads[0]).toMatchObject({ sector: expect.any(String), source });
        const body = calls.filter((c) => c.path === "/v1/places:searchText").at(-1)!.body as { textQuery: string; pageToken?: string };
        out.push(`${body.textQuery}${body.pageToken ? ` [${body.pageToken}]` : ""}`);
      }
      return out;
    };
    // Dos búsquedas por municipio para las clínicas dentales y luego el municipio siguiente
    expect(await queries("clinicas-dentales", 3)).toEqual(["clínica dental en Oviedo, Asturias", "dentista en Oviedo, Asturias", "clínica dental en Gijón, Asturias"]);
    // Con segunda página: la pide antes de pasar a Gijón
    expect(await queries("veterinarias", 3)).toEqual(["clínica veterinaria en Oviedo, Asturias", "clínica veterinaria en Oviedo, Asturias [pagina-2]", "clínica veterinaria en Gijón, Asturias"]);
    // Cada sector lleva su propio avance
    expect(await queries("clinicas-dentales", 1)).toEqual(["dentista en Gijón, Asturias"]);
  });

  it("campaña genérica (España): recorre búsquedas y municipios con su provincia; sin campaña responde 400", async () => {
    const src = new WebhookLeadSource(`${N8N}/webhook/labs24k-leads-campana`, TOKEN);
    const campaign = { id: "espana-oficinas-virtuales:e2e:asesorias", sector: "gestoría",
      queries: ["gestoría en {municipio}, {provincia}", "asesoría fiscal en {municipio}, {provincia}"],
      places: [{ municipio: "Talavera de la Reina", provincia: "Toledo" }, { municipio: "Vigo", provincia: "Pontevedra" }] };
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await src.fetch("asesorias", 5, campaign);
      const city = i < 2 ? "Talavera de la Reina" : "Vigo";
      expect(r.leads.length).toBeGreaterThan(0);
      expect(r.leads[0]).toMatchObject({ sector: "gestoría", city, source: "asesorias" });
      seen.push((calls.filter((c) => c.path === "/v1/places:searchText").at(-1)!.body as { textQuery: string }).textQuery);
    }
    expect(seen).toEqual(["gestoría en Talavera de la Reina, Toledo", "asesoría fiscal en Talavera de la Reina, Toledo", "gestoría en Vigo, Pontevedra"]);
    // Otra campaña lleva su propio avance
    await src.fetch("asesorias", 5, { ...campaign, id: "otra" });
    expect((calls.filter((c) => c.path === "/v1/places:searchText").at(-1)!.body as { textQuery: string }).textQuery).toBe("gestoría en Talavera de la Reina, Toledo");
    expect((await hook("labs24k-leads-campana", { source: "asesorias", max: 5 }, { authorization: `Bearer ${TOKEN}` })).status).toBe(400);
  });

  it("enriquecimiento en cascada: email genérico de la web y, si no hay, Hunter", async () => {
    const port = new URL(FAKE).port;
    const enrich = new WebhookEnrichment(`${N8N}/webhook/labs24k-enrich-cascada`, TOKEN);
    const base = { id: "l", company: "Clínica Dental Sol", city: "Madrid", email: null, phone: null, employees: 0, metadata: {} } as unknown as Parameters<WebhookEnrichment["enrich"]>[0];
    const raw = await (await hook("labs24k-enrich-cascada", { company: "x", website: `http://127.0.0.1:${port}` }, { authorization: `Bearer ${TOKEN}` })).json();
    expect(raw).toMatchObject({ found: true, email: "info@dentalsol.example", source: "web" });
    const web = await enrich.enrich({ ...base, metadata: { website: `http://127.0.0.1:${port}` } } as typeof base);
    expect(web).toMatchObject({ found: true, email: "info@dentalsol.example", phone: "+34 910 000 001" });
    const before = calls.filter((c) => c.path === "/v2/domain-search").length;
    const hunter = await enrich.enrich({ ...base, metadata: { website: `http://localhost:${port}` } } as typeof base);
    expect(hunter).toMatchObject({ found: true, email: "direccion@dentalsol.example", contact: "Marta Gil" });
    expect(calls.filter((c) => c.path === "/v2/domain-search").length).toBe(before + 1);
    // Sin web: no se inventa nada
    expect(await enrich.enrich({ ...base, metadata: {} } as typeof base)).toMatchObject({ found: false });
  });

  it("conectores de la plataforma contra n8n: email, calendario, voz, enriquecimiento y Apify con el contrato exacto", async () => {
    const email = await new WebhookMessaging("email", `${N8N}/webhook/labs24k-email`, TOKEN)
      .send({ leadId: "lead_e2e_1", to: "direccion@dentalsol.example", subject: "Llamadas perdidas", body: "Hola Marta,\n¿hablamos?", variantId: null });
    expect(email.status).toBe("queued");
    const sent = calls.filter((c) => c.path === "/emails").at(-1)!;
    expect(sent.body).toMatchObject({ to: ["direccion@dentalsol.example"], subject: "Llamadas perdidas", text: "Hola Marta,\n¿hablamos?" });
    expect((sent.body as { html: string }).html).toContain("Hola Marta,<br>¿hablamos?");

    const booking = await new WebhookCalendar(`${N8N}/webhook/labs24k-calendar`, TOKEN).book(lead());
    expect(booking).toMatchObject({ booked: true, slot: "2026-12-02T10:00:00.000+01:00" });
    expect(calls.filter((c) => c.path === "/v2/bookings").at(-1)!.body).toMatchObject({ eventTypeId: 123456, attendee: { email: "direccion@dentalsol.example", language: "es" }, metadata: { leadId: "lead_e2e_1" } });

    const call = await new WebhookVoice(`${N8N}/webhook/labs24k-voice`, TOKEN).call(lead(), "Guion de prueba");
    expect(call.outcome).toBe("queued");
    expect(calls.filter((c) => c.path === "/call").at(-1)!.body).toMatchObject({ customer: { number: "+34910000001" }, metadata: { leadId: "lead_e2e_1" } });

    const en = await new WebhookEnrichment(`${N8N}/webhook/labs24k-enrich`, TOKEN).enrich(lead({ email: null }));
    expect(en).toMatchObject({ found: true, email: "direccion@dentalsol.example", contact: "Marta Gil" });

    const ap = await new WebhookLeadSource(`${N8N}/webhook/labs24k-leads-apify`, TOKEN).fetch("principal", 5);
    expect(ap.leads[0]).toMatchObject({ company: "Dental Apify", email: "hola@apify-dental.example", source: "principal" });
  });

  it("eventos de vuelta: rebote de Resend, baja por respuesta y resultado de llamada de Vapi llegan a la plataforma", async () => {
    const find = async (q: string) => ((await (await s.api(`/api/leads?q=${encodeURIComponent(q)}`)).json()) as { items: { id: string; email: string | null; stage: string; company: string }[] }).items[0]!;
    const target = await find("Sonrisas");
    // Rebote (formato de los webhooks de Resend)
    await s.api(`/api/workspace/connections`, { method: "GET" });
    const withEmail = await find("Clínica Dental Sol");
    const r1 = await hook("labs24k-events", { type: "email.bounced", data: { to: [withEmail.email] } });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ forwarded: { type: "bounce" } });
    expect((await find("Clínica Dental Sol")).stage).toBe("disqualified");
    // Ingesta de un lead con email y respuesta pidiendo la baja
    await fetch(`${s.url}/api/webhooks/${s.workspaceId}/leads`, { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": s.webhookSecret },
      body: JSON.stringify({ source: "web", leads: [{ company: "Dental Respuesta", email: "info@respuesta.example" }] }) });
    const r2 = await hook("labs24k-events", { from: "Info <info@respuesta.example>", subject: "Re: llamadas", text: "Por favor, dadme de baja" });
    expect(await r2.json()).toMatchObject({ forwarded: { type: "unsubscribe", email: "info@respuesta.example" } });
    expect((await find("Dental Respuesta")).stage).toBe("unsubscribed");
    // Respuesta con interés: llega con su texto (lo lee el Analista de interés)
    await fetch(`${s.url}/api/webhooks/${s.workspaceId}/leads`, { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": s.webhookSecret },
      body: JSON.stringify({ source: "web", leads: [{ company: "Fisio Interesada", email: "hola@fisio-interesada.example" }] }) });
    const r2b = await hook("labs24k-events", { from: "hola@fisio-interesada.example", subject: "Re: una idea", text: "Me interesa, llámeme mañana por la mañana" });
    expect(await r2b.json()).toMatchObject({ forwarded: { type: "reply", email: "hola@fisio-interesada.example", text: "Me interesa, llámeme mañana por la mañana", subject: "Re: una idea" } });
    // (Solo cuenta como respuesta si ya se le había escrito; un lead sin contactar no cambia de etapa)
    expect((await find("Fisio Interesada")).stage).toBe("sourced");
    // Informe de fin de llamada de Vapi → evento «call» en la plataforma
    const r3 = await hook("labs24k-voice-result", { message: { type: "end-of-call-report", endedReason: "customer-ended-call",
      call: { metadata: { leadId: target.id } }, analysis: { structuredData: { outcome: "do_not_call" } } } });
    expect(await r3.json()).toMatchObject({ forwarded: { type: "call", leadId: target.id, outcome: "do_not_call" } });
    expect((await find("Sonrisas")).stage).toBe("unsubscribed");
    // Mensajes que no son de fin de llamada se ignoran
    expect(await (await hook("labs24k-voice-result", { message: { type: "status-update" } })).json()).toMatchObject({ ignored: "status-update" });
  });
});
