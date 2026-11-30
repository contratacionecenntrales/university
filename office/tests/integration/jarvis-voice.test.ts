// Modo Jarvis (HUD) con voz simulada: el "micrófono" dice frases y un sintetizador espía registra lo que Jarvis pronuncia.
import { createRequire } from "node:module";

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OfficeSnapshot } from "@/domain/types";

import { startServer, type TestServer } from "./server";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: [process.cwd(), "/opt/node-tools/node_modules"] })) as typeof import("playwright");

const VOICE_STUB = () => {
  const w = window as unknown as Record<string, unknown> & { __spoken: string[]; __say: string[] };
  w.__spoken = []; w.__say = [];
  navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error("sin micrófono en pruebas"));
  class FakeRec {
    lang = "es-ES"; continuous = false; interimResults = false; _stopped = false;
    onresult: ((e: unknown) => void) | null = null; onend: (() => void) | null = null; onerror: ((e: unknown) => void) | null = null;
    start() {
      const tick = () => {
        if (this._stopped) return;
        const phrase = w.__say.shift();
        if (phrase) {
          this.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: phrase }, isFinal: true, length: 1 }] });
          if (!this.continuous) { this._stopped = true; setTimeout(() => this.onend?.(), 30); return; }
        }
        setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    }
    stop() { this._stopped = true; setTimeout(() => this.onend?.(), 10); }
    abort() { this._stopped = true; }
  }
  w.SpeechRecognition = FakeRec; w.webkitSpeechRecognition = FakeRec;
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
    getVoices: () => [{ name: "Jorge", lang: "es-ES" }], cancel() {},
    speak(u: { text: string; onend?: () => void }) { w.__spoken.push(u.text); setTimeout(() => u.onend?.(), 60); },
  } });
  w.SpeechSynthesisUtterance = function (this: { text: string }, t: string) { this.text = t; };
};

let s: TestServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const state = async () => (await (await s.api("/api/state")).json()) as OfficeSnapshot;
const say = (t: string) => page.evaluate((x: string) => (window as unknown as { __say: string[] }).__say.push(x), t);
const spokenCount = () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length);
const spoken = () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);

beforeAll(async () => {
  s = await startServer();
  await s.api("/api/policy", { method: "PATCH", json: { autoResolveMaxRisk: "none" } });
  await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 150 } });
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await ctx.newPage();
  page.on("pageerror", (e: Error) => errors.push(e.message));
  page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(VOICE_STUB);
  await ctx.addCookies([{ name: "sid", value: s.cookie.slice(4), url: s.url }]);
  await page.goto(`${s.url}/app/jarvis`);
});
afterAll(async () => { await browser?.close(); await s?.stop(); });

describe("Modo Jarvis por voz", () => {
  it("al iniciar saluda en voz alta con el estado real", async () => {
    await page.getByRole("button", { name: "Iniciar Jarvis" }).click();
    await expect.poll(spokenCount, { timeout: 10_000 }).toBeGreaterThan(0);
    const st = await state();
    expect((await spoken())[0]).toMatch(/Sistemas en línea/);
    expect((await spoken())[0]).toContain(`Tick ${st.metrics.tick}`);
    await expect.poll(() => page.getAttribute("[data-core-state]", "data-core-state")).toBe("listening");
  });

  it("«Jarvis, …» en una sola frase: escucha, responde por escrito y en voz", async () => {
    const n = await spokenCount();
    await say("Jarvis, ¿qué decisiones hay?");
    await expect.poll(spokenCount, { timeout: 10_000 }).toBeGreaterThan(n);
    expect((await spoken()).at(-1)).toMatch(/decisi/);
    expect((await spoken()).at(-1)).not.toMatch(/\d\.$/); // no corta frases en los decimales
    await expect.poll(() => page.locator("[data-jarvis-reply]").textContent()).toMatch(/decisi/);
  });

  it("sin la palabra «Jarvis» no reacciona", async () => {
    const n = await spokenCount();
    await say("pausa el email");
    await page.waitForTimeout(1200);
    expect(await spokenCount()).toBe(n);
    expect((await state()).agents.find((a) => a.id === "sequencer")!.pausedBy).not.toBe("human");
  });

  it("«Jarvis» a secas lo despierta y la siguiente frase es la orden", async () => {
    await say("Jarvis");
    await expect.poll(() => page.getAttribute("[data-core-state]", "data-core-state")).toBe("awake");
    await say("pausa el email");
    await expect.poll(async () => (await state()).agents.find((a) => a.id === "sequencer")!.pausedBy, { timeout: 10_000 }).toBe("human");
  });

  it("propuesta + «Jarvis, confirmar» por voz aplica el cambio y lo anuncia una sola vez", async () => {
    await say("Jarvis, sube la cuota diaria a 444");
    await page.waitForSelector("[data-proposal]", { timeout: 10_000 });
    expect((await state()).policy.dailySendCap).not.toBe(444);
    const n = await spokenCount();
    await say("Jarvis, confirmar");
    await expect.poll(async () => (await state()).policy.dailySendCap, { timeout: 10_000 }).toBe(444);
    await expect.poll(() => page.locator("[data-proposal]").count()).toBe(0);
    await expect.poll(spokenCount).toBeGreaterThan(n);
    const said = (await spoken()).slice(n);
    expect(said.filter((t: string) => /Confirmado/.test(t))).toHaveLength(1);
  });

  it("«Jarvis, cancelar» descarta la propuesta", async () => {
    await say("Jarvis, sube la cuota diaria a 999");
    await page.waitForSelector("[data-proposal]", { timeout: 10_000 });
    await say("Jarvis, cancelar");
    await expect.poll(() => page.locator("[data-proposal]").count(), { timeout: 10_000 }).toBe(0);
    expect((await state()).policy.dailySendCap).toBe(444);
  });

  it("«llámame …» personaliza el saludo", async () => {
    await say("Jarvis, llámame Alex");
    await expect.poll(async () => (await spoken()).at(-1), { timeout: 5000 }).toBe("Entendido. Te llamaré Alex.");
  });

  it("también se puede escribir (sin micrófono)", async () => {
    await page.getByRole("button", { name: "Teclado" }).click();
    const input = page.getByRole("textbox", { name: "Escribe a Jarvis" });
    await input.fill("reanuda el email");
    await input.press("Enter");
    await expect.poll(async () => (await state()).agents.find((a) => a.id === "sequencer")!.pausedBy, { timeout: 10_000 }).toBeNull();
  });

  it("sin errores en consola", () => { expect(errors).toEqual([]); });
});
