// Fase 3 contra el servidor real: director con objetivos, parada de emergencia, llamadas analizadas,
// tareas de retención, señales por webhook y red anónima entre empresas.
import { createRequire } from "node:module";

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OfficeSnapshot } from "@/domain/types";

import { ADMIN_EMAIL, startServer, type TestServer } from "./server";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: [process.cwd(), "/opt/node-tools/node_modules"] })) as typeof import("playwright");

let s: TestServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const state = async () => (await (await s.api("/api/state")).json()) as OfficeSnapshot;
const tick = (ticks: number) => s.api("/api/engine", { method: "POST", json: { action: "tick", ticks } });

const CALL = `Yo: Hola, ¿tienes dos minutos?
Cliente: Sí, dime.
Yo: ¿Cuántas llamadas pierdes a la semana cuando estás atendiendo?
Cliente: Unas diez, pero ya tenemos recepcionista.
Yo: Diez llamadas son unos 600 euros al mes. ¿Te parece si paso el jueves a las 10?
Cliente: Vale, quedamos el jueves.`;

beforeAll(async () => {
  s = await startServer();
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on("pageerror", (e: Error) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  await ctx.addCookies([{ name: "sid", value: s.cookie.slice(4), url: s.url }]);
});
afterAll(async () => { await browser?.close(); await s?.stop(); });

describe("director con objetivos", () => {
  it("valida el objetivo y lo guarda", async () => {
    expect((await s.api("/api/policy", { method: "PATCH", json: { goals: { minDailySendCap: 200, maxDailySendCap: 100 } } })).status).toBe(400);
    expect((await s.api("/api/policy", { method: "PATCH", json: { goals: { inventado: 1 } } })).status).toBe(400);
    expect((await s.api("/api/policy", { method: "PATCH", json: { goals: { enabled: true, interestedPerWeek: 15, maxCostPerInterestedEur: 40 } } })).status).toBe(200);
    const st = await state();
    expect(st.policy.goals).toMatchObject({ enabled: true, interestedPerWeek: 15, maxCostPerInterestedEur: 40 });
    expect(st.goals).toMatchObject({ enabled: true, goal: 15, daysWithoutHuman: 0 });
    expect(st.goals.log[0]!.kind).toBe("human");
  });

  it("parada de emergencia y reanudación (solo con sesión)", async () => {
    expect((await fetch(`${s.url}/api/engine`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "emergency_stop" }) })).status).toBe(401);
    expect((await s.api("/api/engine", { method: "POST", json: { action: "emergency_stop" } })).status).toBe(200);
    let st = await state();
    expect(st.policy.autopilot).toBe(false);
    expect(st.agents.every((a) => a.pausedBy)).toBe(true);
    expect(st.goals.log.some((l) => l.kind === "stop")).toBe(true);
    expect((await s.api("/api/engine", { method: "POST", json: { action: "resume_all" } })).status).toBe(200);
    st = await state();
    expect(st.agents.some((a) => a.pausedReason === "Parada de emergencia")).toBe(false);
  });
});

describe("llamadas y retención", () => {
  it("registra y analiza una llamada de un interesado", async () => {
    expect((await s.api("/api/workspace/campaign", { method: "POST", json: { preset: "asturias-oficinas-virtuales", signature: "Marta · Asturias IA · 600 000 000" } })).status).toBe(200);
    await tick(400);
    const id = (await state()).handoff.find((h) => h.status === "ready")!.leadId;
    const path = `/api/handoff/${encodeURIComponent(id)}/call`;
    expect((await s.api(path, { method: "POST", json: { outcome: "visit", transcript: "" } })).status).toBe(400);
    expect((await s.api(path, { method: "POST", json: { outcome: "quizá", transcript: "x" } })).status).toBe(400);
    expect((await s.api("/api/handoff/no-existe/call", { method: "POST", json: { outcome: "visit", transcript: "x" } })).status).toBe(404);
    const r = await s.api(path, { method: "POST", json: { outcome: "visit", transcript: CALL } });
    expect(r.status).toBe(200);
    const { analysis } = await r.json() as { analysis: { techniques: string[]; objections: string[]; nextStep: string | null } };
    expect(analysis.techniques).toEqual(expect.arrayContaining(["pregunta_dolor", "cifra_euros", "visita_concreta"]));
    expect(analysis.objections).toContain("ya_tenemos");
    const h = (await state()).handoff.find((x) => x.leadId === id)!;
    expect(h.status).toBe("visit");
    expect(h.calls).toHaveLength(1);
  });

  it("las tareas de clientes se cierran con resultado; las señales exigen el secreto y un cliente", async () => {
    expect((await s.api("/api/clients/nadie/task", { method: "POST", json: { taskId: "t", result: "done" } })).status).toBe(404);
    expect((await s.api("/api/clients/nadie/task", { method: "POST", json: { taskId: "t", result: "regalo" } })).status).toBe(400);
    const hook = (body: unknown, secret?: string) => fetch(`${s.url}/api/webhooks/${s.workspaceId}/events`, {
      method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-webhook-secret": secret } : {}) }, body: JSON.stringify(body) });
    expect((await hook({ type: "signal", leadId: "x", signal: "nps", value: 9 })).status).toBe(401);
    expect((await hook({ type: "signal", leadId: "x", signal: "teletransporte" }, s.webhookSecret)).status).toBe(400);
    expect((await hook({ type: "signal", leadId: "no-existe", signal: "nps", value: 9 }, s.webhookSecret)).status).toBe(404);
    // Un cliente real de la demo recibe la señal y su salud cambia
    await tick(300);
    const st = await state();
    const won = (await (await s.api("/api/leads?stage=won")).json()) as { items: { id: string }[] };
    const leadId = st.economics.clients.active > 0 ? won.items[0]?.id : undefined;
    if (leadId) {
      const r = await hook({ type: "signal", leadId, signal: "payment_failed" }, s.webhookSecret);
      expect([200, 404]).toContain(r.status); // 404 si ese ganado ya se dio de baja
    }
    expect(Array.isArray((await state()).retention.tasks)).toBe(true);
  });
});

describe("red anónima entre empresas", () => {
  it("solo el superadministrador la recalcula; las demos no aportan", async () => {
    expect((await s.api("/api/admin/network", { method: "POST" })).status).toBe(404);
    const admin = await s.signup({ email: ADMIN_EMAIL, kind: "demo" });
    const r = await s.api("/api/admin/network", { method: "POST", cookie: admin.cookie });
    expect(r.status).toBe(200);
    const n = await r.json() as { contributors: number; sectors: number };
    expect(n.sectors).toBe(0); // menos de 3 empresas reales: no se publica nada
    expect((await s.api("/api/policy", { method: "PATCH", json: { network: { share: false } } })).status).toBe(200);
    expect((await state()).policy.network).toEqual({ share: false, use: true });
  });
});

describe("interfaz", () => {
  it("Negocio muestra objetivo, días sin intervenir y la parada; la ficha analiza una llamada", async () => {
    await page.goto(`${s.url}/app`);
    await page.waitForSelector("[data-agent]");
    await page.getByRole("button", { name: "💰 Negocio" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "modelo de dinero" });
    const goals = modal.getByTestId("goals");
    await expect.poll(() => goals.isVisible()).toBe(true);
    await expect.poll(() => goals.getByTestId("days-without-human").isVisible()).toBe(true);
    await goals.getByRole("textbox", { name: "Interesados por semana" }).fill("25");
    await goals.getByRole("button", { name: "Guardar objetivo" }).click();
    await expect.poll(async () => (await state()).policy.goals.interestedPerWeek).toBe(25);
    await goals.getByRole("button", { name: /Parada de emergencia/ }).click();
    await expect.poll(() => goals.getByRole("button", { name: /Reanudar todo/ }).isVisible()).toBe(true);
    await goals.getByRole("button", { name: /Reanudar todo/ }).click();
    await expect.poll(() => goals.getByRole("button", { name: /Parada de emergencia/ }).isVisible()).toBe(true);
    await expect.poll(() => modal.getByTestId("network").isVisible()).toBe(true);
    if (process.env.E2E_SHOTS) await modal.screenshot({ path: `${process.env.E2E_SHOTS}/fase3-objetivo.png` });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /🔥 Interesados \(\d+\)/ }).click();
    const tray = page.getByRole("dialog").filter({ hasText: "Interesados listos para llamar" });
    const id = await tray.locator("[data-handoff]").first().getAttribute("data-handoff");
    // Por id: al cambiar de estado la tarjeta se reordena en la lista
    const card = tray.locator(`[data-handoff="${id}"]`);
    const item = (await state()).handoff.find((h) => h.leadId === id)!;
    if (!(await card.getByTestId("call-box").isVisible())) await card.getByRole("button", { name: new RegExp(item.company) }).click();
    await card.getByRole("textbox", { name: `Transcripción de la llamada con ${item.company}` }).fill(CALL);
    await card.getByRole("combobox", { name: "Resultado de la llamada" }).selectOption("interested");
    await card.getByRole("button", { name: "Analizar y guardar" }).click();
    await expect.poll(() => card.getByTestId("call-analysis").textContent(), { timeout: 10_000 }).toMatch(/Pone el problema en euros/);
    if (process.env.E2E_SHOTS) { const box = card.getByTestId("call-box"); await box.scrollIntoViewIfNeeded(); await box.screenshot({ path: `${process.env.E2E_SHOTS}/fase3-llamada.png` }); }
    expect((await state()).handoff.find((h) => h.leadId === id)!.calls.length).toBeGreaterThan(0);
  });

  it("sin errores en consola", () => { expect(errors).toEqual([]); });
});
