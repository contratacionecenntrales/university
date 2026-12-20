// Prueba de extremo a extremo con navegador real (Chromium) sobre el servidor de producción.
import { createRequire } from "node:module";

import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OfficeSnapshot } from "@/domain/types";

import { startServer, type TestServer } from "./server";

// Playwright está instalado globalmente en el entorno de CI/desarrollo
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: [process.cwd(), "/opt/node-tools/node_modules"] })) as typeof import("playwright");

let s: TestServer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];

const state = async () => (await (await s.api("/api/state")).json()) as OfficeSnapshot;
const tickText = () => page.locator("header p").first().textContent();
async function waitTick(n: number) {
  await expect.poll(async () => Number((await tickText())?.match(/tick (\d+)/)?.[1]), { timeout: 15_000 }).toBe(n);
}

beforeAll(async () => {
  s = await startServer();
  browser = await chromium.launch();
  // reducedMotion: verifica además que la app respeta prefers-reduced-motion (sin animaciones, elementos estables)
  ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  page = await ctx.newPage();
  page.on("pageerror", (e: Error) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("dialog", (d: { accept(): Promise<void> }) => void d.accept());
  await ctx.addCookies([{ name: "sid", value: s.cookie.slice(4), url: s.url }]);
  await page.goto(`${s.url}/app`);
  await page.waitForSelector("[data-agent]");
});

afterAll(async () => {
  await browser?.close();
  await s?.stop();
});

describe("Oficina virtual en el navegador", () => {
  it("muestra 20 agentes, el Shared Brain y el Lead Vault", async () => {
    expect(await page.locator("[data-agent]").count()).toBe(20);
    expect(await page.getByRole("button", { name: "Abrir Shared Brain" }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Abrir Lead Vault" }).count()).toBe(1);
    await waitTick(0);
  });

  it("▶ Paso y ⏩ ×25 avanzan el motor y la vista se actualiza en vivo (SSE)", async () => {
    await page.getByRole("button", { name: "▶ Paso" }).click();
    await waitTick(1);
    await page.getByRole("button", { name: "⏩ ×25" }).click();
    await waitTick(26);
    expect(await page.locator(".agent.working").count()).toBeGreaterThan(0);
  });

  it("Auto-Pilot ON/OFF", async () => {
    await page.getByRole("combobox", { name: "Velocidad del ciclo" }).selectOption("400");
    const btn = page.locator("button[aria-pressed]");
    await btn.click();
    await expect.poll(async () => btn.getAttribute("aria-pressed")).toBe("true");
    await expect.poll(async () => Number((await tickText())?.match(/tick (\d+)/)?.[1]), { timeout: 10_000 }).toBeGreaterThan(29);
    await btn.click();
    await expect.poll(async () => btn.getAttribute("aria-pressed")).toBe("false");
    expect((await state()).policy.autopilot).toBe(false);
  });

  it("ficha del agente: métricas, chat con regla permanente, pausa y reanudación", async () => {
    await page.locator('[data-agent="sequencer"]').click();
    const panel = page.getByRole("dialog", { name: "Secuencias Email" });
    await expect.poll(() => panel.isVisible()).toBe(true);
    await expect.poll(() => panel.getByText("Métricas").isVisible()).toBe(true);
    await panel.locator("textarea").fill("Prioriza clínicas dentales esta semana");
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Enviar" }).click();
    await expect.poll(() => panel.getByText(/Entendido/).first().isVisible(), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => panel.getByText("Prioriza clínicas dentales esta semana").count()).toBeGreaterThan(1); // chat + regla
    await panel.getByRole("button", { name: /Pausar/ }).click();
    await expect.poll(async () => page.locator('[data-agent="sequencer"]').getAttribute("class")).toContain("paused");
    await panel.getByRole("button", { name: /Reanudar/ }).click();
    await expect.poll(async () => page.locator('[data-agent="sequencer"]').getAttribute("class")).not.toContain("paused");
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator('aside[role="dialog"][aria-hidden="false"]').count()).toBe(0);
  });

  it("bandeja de decisiones: resolver con un clic y verla en 'Resueltas'", async () => {
    await s.api("/api/policy", { method: "PATCH", json: { autoResolveMaxRisk: "none" } });
    for (let i = 0; i < 8 && !(await state()).decisions.some((d) => d.status === "pending"); i++) {
      await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 150 } });
    }
    const pending = (await state()).decisions.find((d) => d.status === "pending")!;
    expect(pending).toBeDefined();
    const card = page.locator("article", { hasText: pending.title }).first();
    await expect.poll(() => card.isVisible(), { timeout: 10_000 }).toBe(true);
    await card.getByRole("button").first().click();
    await expect.poll(async () => (await state()).decisions.find((d) => d.id === pending.id)?.status).toBe("resolved");
    await page.getByRole("tab", { name: "Resueltas" }).click();
    await expect.poll(() => page.locator("article", { hasText: pending.title }).getByText("👤 Humano").first().isVisible()).toBe(true);
    await page.getByRole("tab", { name: "Tests A/B" }).click();
    await expect.poll(() => page.getByText(/Test 1/).first().isVisible()).toBe(true);
    await page.getByRole("tab", { name: /Decisiones/ }).click();
  });

  it("Shared Brain: añadir, editar (manteniendo ámbito multi-agente), desactivar y eliminar", async () => {
    await page.getByRole("button", { name: "🧠 Shared Brain" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "Shared Brain · memoria compartida" });
    await expect.poll(() => modal.isVisible()).toBe(true);
    await modal.getByPlaceholder("Título").fill("Regla E2E");
    await modal.getByPlaceholder("Contenido").fill("Contenido de prueba E2E");
    await modal.getByRole("button", { name: "Añadir al cerebro" }).click();
    const item = modal.locator("li", { hasText: "Regla E2E" });
    await expect.poll(() => item.isVisible()).toBe(true);
    // editar una entrada multi-agente sin perder su ámbito
    const multi = modal.locator("li", { hasText: "Objeción: «Es caro»" });
    await multi.getByRole("button", { name: "Editar" }).click();
    await modal.getByPlaceholder("Contenido").fill("Reencuadrar en coste de oportunidad");
    await modal.getByRole("button", { name: "Guardar" }).click();
    await expect.poll(async () => {
      const b = (await (await s.api("/api/brain")).json()) as { id: string; scope: string[] | "all"; content: string }[];
      return b.find((x) => x.id === "b-obj-price");
    }).toMatchObject({ content: "Reencuadrar en coste de oportunidad", scope: ["objection_handler", "caller", "closer"] });
    await item.getByRole("button", { name: "Desactivar" }).click();
    await expect.poll(() => item.getByRole("button", { name: "Activar" }).isVisible()).toBe(true);
    await item.getByRole("button", { name: "Eliminar" }).click();
    await expect.poll(() => modal.locator("li", { hasText: "Regla E2E" }).count()).toBe(0);
    await page.keyboard.press("Escape");
  });

  it("Lead Vault: filtrar, buscar y ver el historial de un lead", async () => {
    await page.getByRole("button", { name: "🗄 Lead Vault" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "Lead Vault ·" });
    await expect.poll(() => modal.locator("tbody tr").count()).toBeGreaterThan(1);
    await expect.poll(() => modal.locator("tbody tr td:nth-child(4)").count()).toBeGreaterThan(0);
    await modal.getByRole("button", { name: /^Cualificado/ }).click();
    await expect.poll(async () => (await modal.locator("tbody tr td:nth-child(4)").allTextContents()).every((t: string) => t === "Cualificado")).toBe(true);
    const firstCompany = (await modal.locator("tbody tr td:first-child .font-medium").first().textContent())!;
    await modal.getByPlaceholder(/Buscar empresa/).fill(firstCompany);
    await expect.poll(() => modal.locator("tbody tr").count()).toBeGreaterThanOrEqual(1);
    await modal.locator("tbody tr").first().click();
    await expect.poll(() => modal.getByText("Historial").isVisible()).toBe(true);
    await modal.getByRole("button", { name: "← Volver" }).click();
    await page.keyboard.press("Escape");
  });

  it("Autonomía: guardar políticas y ver conectores", async () => {
    await page.getByRole("button", { name: "⚙ Autonomía" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "Autonomy Engine" });
    await modal.locator("select").first().selectOption("medium");
    await expect.poll(() => modal.getByText("○ simulado").first().isVisible()).toBe(true);
    // Crecimiento: señal para reservar y oferta anual
    const growth = modal.getByTestId("growth-policy");
    await growth.getByLabel(/Señal para reservar/).fill("40");
    await growth.getByLabel(/Oferta de pago anual/).uncheck();
    await modal.getByRole("button", { name: "Guardar políticas" }).click();
    await expect.poll(async () => (await state()).policy.autoResolveMaxRisk).toBe("medium");
    const g = (await state()).policy.growth;
    expect(g).toMatchObject({ depositEur: 40, annualOffer: false, leadMagnet: true });
    await s.api("/api/policy", { method: "PATCH", json: { growth: { depositEur: 0, annualOffer: true } } });
  });

  it("filtros de zona/estado atenúan el resto de agentes", async () => {
    await page.getByRole("combobox", { name: "Filtrar zona" }).selectOption("calling");
    await expect.poll(async () => page.locator('[data-agent="caller"]').getAttribute("class")).not.toContain("dim");
    await expect.poll(async () => page.locator('[data-agent="prospector"]').getAttribute("class")).toContain("dim");
    await page.getByRole("combobox", { name: "Filtrar zona" }).selectOption("all");
    await expect.poll(async () => page.locator('[data-agent="prospector"]').getAttribute("class")).not.toContain("dim");
  });

  it("zoom y arrastre del mapa; arrastrar sobre un agente no abre su ficha", async () => {
    const g = page.locator("svg[aria-label='Mapa isométrico de la oficina virtual'] > g").first();
    const before = await g.getAttribute("transform");
    await page.getByRole("button", { name: "Acercar" }).click();
    expect(await g.getAttribute("transform")).not.toBe(before);
    const box = (await page.locator('[data-agent="analyst"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 60, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await page.locator('aside[role="dialog"][aria-hidden="false"]').count()).toBe(0); // la ficha no se abrió
    await page.getByRole("button", { name: "Restablecer vista" }).click();
    expect(await g.getAttribute("transform")).toBe(before);
  });

  it("móvil: sin scroll horizontal y la lista de agentes abre la ficha", async () => {
    const m = await ctx.newPage();
    m.on("pageerror", (e: Error) => errors.push(`mobile pageerror: ${e.message}`));
    await m.setViewportSize({ width: 390, height: 844 });
    await m.goto(`${s.url}/app`);
    await m.waitForSelector("[data-agent]");
    expect(await m.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await m.getByRole("button", { name: /^Agenda/ }).last().click();
    await expect.poll(() => m.getByRole("dialog", { name: "Agenda" }).getAttribute("aria-hidden")).toBe("false");
    await m.close();
  });

  it("modo claro carga sin errores", async () => {
    const light = await browser.newContext({ colorScheme: "light" });
    const p = await light.newPage();
    p.on("pageerror", (e: Error) => errors.push(`light pageerror: ${e.message}`));
    await light.addCookies([{ name: "sid", value: s.cookie.slice(4), url: s.url }]);
    await p.goto(`${s.url}/app`);
    await p.waitForSelector("[data-agent]");
    const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(238, 242, 247)");
    await light.close();
  });

  it("Jarvis: briefing, sugerencias, órdenes por chat y confirmación de propuestas", async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole("tab", { name: /Jarvis/ }).click();
    await expect.poll(() => page.getByText("Briefing").isVisible()).toBe(true);
    // sugerencia rápida
    await page.getByRole("button", { name: "¿Cómo vamos?" }).click();
    await expect.poll(() => page.getByText(/Vamos por el tick/).last().isVisible(), { timeout: 10_000 }).toBe(true);
    // orden por chat: pausa el email -> el mapa lo refleja
    const input = page.getByRole("textbox", { name: "Mensaje para Jarvis" });
    await input.fill("pausa el email");
    await input.press("Enter");
    await expect.poll(async () => page.locator('[data-agent="sequencer"]').getAttribute("class"), { timeout: 10_000 }).toContain("paused");
    await input.fill("reanuda el email");
    await input.press("Enter");
    await expect.poll(async () => page.locator('[data-agent="sequencer"]').getAttribute("class"), { timeout: 10_000 }).not.toContain("paused");
    // propuesta con confirmación
    await input.fill("sube la cuota diaria a 555");
    await input.press("Enter");
    const card = page.locator("[data-proposal]").last();
    await expect.poll(() => card.isVisible(), { timeout: 10_000 }).toBe(true);
    expect((await state()).policy.dailySendCap).not.toBe(555);
    await card.getByRole("button", { name: "Confirmar" }).click();
    await expect.poll(async () => (await state()).policy.dailySendCap, { timeout: 10_000 }).toBe(555);
    await expect.poll(() => page.getByText(/Confirmado: Cambiar política/).last().isVisible()).toBe(true);
    // el agente del mapa se llama Jarvis
    expect(await page.locator('[data-agent="director"]').getAttribute("aria-label")).toMatch(/^Jarvis/);
  });

  it("💰 Negocio: cuentas, embudo, cuello de botella y escalera de ofertas", async () => {
    await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 300 } });
    await page.getByRole("button", { name: "💰 Negocio" }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "modelo de dinero" });
    await expect.poll(() => modal.isVisible()).toBe(true);
    const st = await state();
    expect(await modal.locator("[data-bottleneck]").getAttribute("data-bottleneck")).toBe(st.economics.bottleneck.constraint);
    await expect.poll(() => modal.getByText(st.economics.bottleneck.title).isVisible()).toBe(true);
    for (const t of ["LTGP : CAC", "MRR", "Embudo frente a referencia", "Escalera de ofertas", "Upsells", "Referidos",
      "Clientes y retención", "Por fuente", "Por sector", "Informes semanales", "Salud media", "Testimonios"]) {
      expect(await modal.getByText(t, { exact: true }).first().isVisible()).toBe(true);
    }
    // Segmentos: una fila por fuente con datos
    expect(await modal.getByTestId("segments").locator("tbody tr").count()).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    // Jarvis responde de negocio
    await page.getByRole("tab", { name: /Jarvis/ }).click();
    const input = page.getByRole("textbox", { name: "Mensaje para Jarvis" });
    await input.fill("¿cuál es mi cuello de botella?");
    await input.press("Enter");
    await expect.poll(() => page.getByText(/cuello de botella/i).last().isVisible(), { timeout: 10_000 }).toBe(true);
    await input.fill("¿qué fuente rinde más?");
    await input.press("Enter");
    await expect.poll(() => page.getByText(/lo que más rinde por cada contacto|Aún no hay datos suficientes por fuente/).last().isVisible(), { timeout: 10_000 }).toBe(true);
  });

  it("🔥 Interesados: campaña de Asturias, ficha de visita y marcar como llamado", async () => {
    expect((await s.api("/api/workspace/campaign", { method: "POST", json: { preset: "asturias-oficinas-virtuales", signature: "Marta · Asturias IA · 600 000 000" } })).status).toBe(200);
    await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 400 } });
    const ready = (await state()).handoff.filter((h) => h.status === "ready");
    expect(ready.length).toBeGreaterThan(0);
    await page.getByRole("button", { name: /🔥 Interesados \(\d+\)/ }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "Interesados listos para llamar" });
    await expect.poll(() => modal.isVisible()).toBe(true);
    const card = modal.locator("[data-handoff]").first();
    const id = await card.getAttribute("data-handoff");
    const item = (await state()).handoff.find((h) => h.leadId === id)!;
    await card.getByRole("button", { name: new RegExp(item.company) }).click();
    await expect.poll(() => card.getByText("Guion de llamada").isVisible()).toBe(true);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/interesados.png` });
    await card.getByRole("textbox", { name: `Nota sobre ${item.company}` }).fill("Le llamo el lunes a primera hora");
    await card.getByRole("button", { name: "Llamado", exact: true }).click();
    await expect.poll(async () => (await state()).handoff.find((h) => h.leadId === id)?.status).toBe("called");
    expect((await state()).handoff.find((h) => h.leadId === id)!.notes.at(-1)?.text).toBe("Le llamo el lunes a primera hora");
    await page.keyboard.press("Escape");
  });

  it("ningún error en consola durante toda la sesión", () => {
    expect(errors).toEqual([]);
  });
});
