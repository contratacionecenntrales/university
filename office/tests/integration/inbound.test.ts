// Captación entrante contra el servidor real: formulario público, páginas por sector y ciudad, referidos y motores.
import { createRequire } from "node:module";

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OfficeSnapshot } from "@/domain/types";

import { startServer, type TestServer } from "./server";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: [process.cwd(), "/opt/node-tools/node_modules"] })) as typeof import("playwright");

let s: TestServer;
let browser: Browser;
const json = async <T>(r: Response) => (await r.json()) as T;
const post = (key: string, body: unknown, ip = "10.0.0.1") =>
  fetch(`${s.url}/api/public/${key}/audit`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
type LeadRow = { id: string; company: string; email: string | null; source: string; metadata: Record<string, unknown> };
const leads = async (q: string) => (await json<{ items: LeadRow[] }>(await s.api(`/api/leads?q=${encodeURIComponent(q)}`))).items;

beforeAll(async () => {
  s = await startServer({ kind: "live", env: { PUBLIC_FORM_PER_IP_10MIN: "4" } });
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); await s?.stop(); });

describe("formulario público de auditoría", () => {
  let key = "";

  it("cada espacio tiene su clave estable", async () => {
    const a = await json<{ key: string; formPath: string; live: boolean }>(await s.api("/api/workspace/inbound"));
    const b = await json<{ key: string }>(await s.api("/api/workspace/inbound"));
    expect(a.key).toMatch(/^f[A-Za-z0-9]{8,}$/);
    expect(b.key).toBe(a.key);
    expect(a).toMatchObject({ formPath: `/f/${a.key}`, live: true });
    expect((await fetch(`${s.url}/api/workspace/inbound`)).status).toBe(401);
    key = a.key;
  });

  it("valida, filtra bots y crea el lead con consentimiento", async () => {
    expect((await post("fnoexiste123", { company: "X", email: "a@b.es", consent: true })).status).toBe(404);
    expect((await post(key, { company: "Fisio Norte", email: "ana@fisionorte.es" }, "10.0.0.2")).status).toBe(400); // sin consentimiento
    // Bot: campo trampa o envío instantáneo → responde ok pero no crea nada
    expect((await post(key, { company: "Bot SL", email: "bot@bot.es", consent: true, elapsedMs: 100 }, "10.0.0.3")).status).toBe(200);
    expect(await leads("Bot SL")).toHaveLength(0);
    const r = await post(key, { company: "Fisio Norte", contact: "Ana", email: "ana@fisionorte.es", phone: "+34 600 000 000", city: "Gijón",
      sector: "fisioterapia", page: "/oficina-virtual/fisioterapia/gijon", lostEur: 1320, consent: true, elapsedMs: 9000 }, "10.0.0.4");
    expect(r.status).toBe(200);
    const [lead] = await leads("Fisio Norte");
    expect(lead).toMatchObject({ source: "lead-magnet", email: "ana@fisionorte.es" });
    expect(lead!.metadata).toMatchObject({ inbound: true, consent: true, engine: "contenido", calcLostEur: 1320 });
    expect(String(lead!.metadata.consentText)).toContain("me contacte");
  });

  it("límite por IP", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await post(key, { company: `Spam ${i}`, email: `x${i}@spam.es`, consent: true }, "10.9.9.9")).status);
    expect(codes.slice(0, 4).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });

  it("en el navegador: el formulario del espacio envía y confirma; con ?ref= entra como referido", async () => {
    // Un cliente ganado con su código de referido
    const page = await browser.newPage();
    await page.goto(`${s.url}/f/${key}`);
    await page.getByLabel("Empresa", { exact: true }).fill("Dental Vecina");
    await page.getByLabel("Email", { exact: true }).fill("info@dentalvecina.es");
    await page.getByRole("checkbox").check();
    await page.waitForTimeout(2700); // tiempo mínimo humano
    await page.getByRole("button", { name: "Quiero mi auditoría gratuita" }).click();
    await page.getByTestId("audit-ok").waitFor();
    const [lead] = await leads("Dental Vecina");
    expect(lead).toMatchObject({ source: "lead-magnet" });

    // Referido: código inexistente → entra como contenido; la página lo agradece igualmente
    await page.goto(`${s.url}/f/${key}?ref=abcdefgh23`);
    expect(await page.getByText("Te llega por recomendación").count()).toBe(1);
    expect((await fetch(`${s.url}/f/fnoexiste123`)).status).toBe(404);
    await page.close();
  });
});

describe("páginas por sector y ciudad", () => {
  it("se sirven con su texto, calculadora y enlaces; las que no existen dan 404", async () => {
    const page = await browser.newPage();
    const res = await page.goto(`${s.url}/oficina-virtual/clinicas-dentales/talavera-de-la-reina`);
    expect(res!.status()).toBe(200);
    await expect(page.title()).resolves.toContain("clínica dental en Talavera de la Reina");
    expect(await page.locator("h1").innerText()).toBe("Oficina virtual con IA para clínica dental en Talavera de la Reina");
    const lost = await page.getByTestId("lost").innerText();
    await page.getByLabel("Llamadas al día").fill("40");
    await expect.poll(() => page.getByTestId("lost").innerText()).not.toBe(lost);
    // Sin PUBLIC_FORM_KEY en el servidor, el formulario de las páginas avisa en vez de fallar
    expect(await page.getByText("El formulario no está activo todavía.").count()).toBe(1);
    expect(await page.locator('a[href^="/oficina-virtual/clinicas-dentales/"]').count()).toBeGreaterThan(1);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/pagina-sector-ciudad.png`, fullPage: true });
    await page.close();
    expect((await fetch(`${s.url}/oficina-virtual/clinicas-dentales/narnia`)).status).toBe(404);
    expect((await fetch(`${s.url}/oficina-virtual`)).status).toBe(200);
  });

  it("sitemap y robots", async () => {
    const xml = await (await fetch(`${s.url}/sitemap.xml`)).text();
    expect(xml).toContain("/oficina-virtual/clinicas-dentales/gijon");
    expect((xml.match(/<url>/g) ?? []).length).toBeGreaterThan(2000);
    const robots = await (await fetch(`${s.url}/robots.txt`)).text();
    expect(robots).toContain("Disallow: /app");
    expect(robots).toContain("sitemap.xml");
  });
});

describe("motores de captación", () => {
  it("el gasto por motor se guarda y aparece en el panel de negocio", async () => {
    expect((await s.api("/api/policy", { method: "PATCH", json: { acquisition: { monthlySpendEur: { contenido: 90 } } } })).status).toBe(200);
    expect((await s.api("/api/policy", { method: "PATCH", json: { acquisition: { monthlySpendEur: { tele: 1 } } } })).status).toBe(400);
    const st = await json<OfficeSnapshot>(await s.api("/api/state"));
    const row = st.economics.engines.rows.find((r) => r.engine === "contenido")!;
    expect(row.spendEur).toBe(90);
    expect(row.leads).toBeGreaterThanOrEqual(2);
  });
});
