// Plataforma SaaS sobre el servidor de producción: aislamiento entre empresas, roles, real vs demo,
// conexiones, plan, facturación con Stripe (webhook firmado), consola de plataforma y alta completa en el navegador.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OfficeSnapshot } from "@/domain/types";
import { currentStep, totpAt } from "@/platform/totp";

import { ADMIN_EMAIL, startServer, STRIPE_WEBHOOK_SECRET, type Account, type TestServer } from "./server";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: [process.cwd(), "/opt/node-tools/node_modules"] })) as typeof import("playwright");

let s: TestServer;
let hookServer: Server;
let hookUrl = "";
const hookCalls: { headers: Record<string, unknown>; body: unknown }[] = [];
const json = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  // Webhook local que hace de "n8n" de la empresa
  hookServer = createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      hookCalls.push({ headers: req.headers, body: JSON.parse(b || "{}") });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, leads: [] }));
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/hook`;
  s = await startServer({ kind: "live", env: { ALLOW_HTTP_WEBHOOKS: "1", ALLOW_PRIVATE_WEBHOOKS: "1", WEBHOOK_RATE_PER_MIN: "30" } });
});
afterAll(async () => { await s?.stop(); hookServer?.close(); });

const as = (a: Account) => (p: string, init: RequestInit & { json?: unknown } = {}) => s.api(p, { ...init, cookie: a.cookie });

describe("alta y sesión", () => {
  it("validaciones de alta: términos, contraseña y email duplicado", async () => {
    const base = { email: "nuevo@empresa.test", name: "Nuevo", password: "clave-segura-9", company: "Nueva SL", kind: "live" };
    expect((await s.api("/api/auth/signup", { method: "POST", json: base, cookie: "" })).status).toBe(400); // sin aceptar términos
    expect((await s.api("/api/auth/signup", { method: "POST", json: { ...base, password: "corta", acceptTerms: true }, cookie: "" })).status).toBe(400);
    expect((await s.api("/api/auth/signup", { method: "POST", json: { ...base, email: s.email, acceptTerms: true }, cookie: "" })).status).toBe(409);
  });
  it("login correcto, incorrecto y logout", async () => {
    expect((await s.api("/api/auth/login", { method: "POST", json: { email: s.email, password: "mala-clave-1" }, cookie: "" })).status).toBe(401);
    const c = await s.login(s.email, s.password);
    expect((await s.api("/api/auth/me", { cookie: c })).status).toBe(200);
    expect((await s.api("/api/auth/logout", { method: "POST", cookie: c })).status).toBe(200);
    expect((await s.api("/api/auth/me", { cookie: c })).status).toBe(401);
  });
  it("CSRF: una petición de otro origen con la cookie se rechaza", async () => {
    const r = await s.api("/api/engine", { method: "POST", json: { action: "tick" }, headers: { origin: "https://atacante.example" } });
    expect(r.status).toBe(403);
  });
});

describe("empresa real: sin simulación", () => {
  it("empieza vacía, los canales sin conectar quedan en espera y no se inventan leads", async () => {
    await s.api("/api/engine", { method: "POST", json: { action: "tick", ticks: 30 } });
    const st = await json<OfficeSnapshot>(await s.api("/api/state"));
    expect(st.mode).toBe("live");
    expect(st.metrics.leadsTotal).toBe(0);
    expect(st.sources).toEqual([]);
    expect(st.connectors.find((c) => c.id === "email")!.mode).toBe("off");
    expect(st.agents.find((a) => a.id === "sequencer")!.currentTask).toMatch(/Esperando conexión/);
    expect(st.agents.every((a) => a.metrics.errorsTotal === 0)).toBe(true);
  });

  it("conexiones: se guardan, los secretos se enmascaran, se prueban y activan el canal", async () => {
    const r = await s.api("/api/workspace/connections", { method: "PUT", json: { emailWebhookUrl: hookUrl, outboundToken: "token-salida-1234" } });
    expect(r.status).toBe(200);
    const g = await json<{ values: Record<string, string>; statuses: { id: string; mode: string }[] }>(await s.api("/api/workspace/connections"));
    expect(g.values.emailWebhookUrl).toBe(hookUrl);
    expect(g.values.outboundToken).toBe("••••1234");
    expect(g.statuses.find((x) => x.id === "email")!.mode).toBe("live");
    const t = await json<{ ok: boolean }>(await s.api("/api/workspace/connections/test", { method: "POST", json: { connector: "email" } }));
    expect(t.ok).toBe(true);
    const call = hookCalls.at(-1)!;
    expect(call.headers["x-connection-test"]).toBe("1");
    expect(call.headers.authorization).toBe("Bearer token-salida-1234");
    expect((await s.api("/api/workspace/connections", { method: "PUT", json: { emailWebhookUrl: "ftp://x" } })).status).toBe(400);
    expect((await s.api("/api/workspace/connections", { method: "PUT", json: { hacker: 1 } })).status).toBe(400);
  });

  it("el plan pone el techo de envíos diarios", async () => {
    const r = await s.api("/api/policy", { method: "PATCH", json: { dailySendCap: 99999 } });
    expect(r.status).toBe(400);
    expect((await json<{ error: string }>(r)).error).toMatch(/como máximo 400/);
    expect((await s.api("/api/policy", { method: "PATCH", json: { dailySendCap: 300 } })).status).toBe(200);
  });
});

describe("aislamiento entre empresas", () => {
  it("otra empresa no ve los datos ni puede actuar sobre ellos", async () => {
    const lead = await (await fetch(`${s.url}/api/webhooks/${s.workspaceId}/leads`, { method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": s.webhookSecret },
      body: JSON.stringify({ source: "web", leads: [{ company: "Secreto SL", email: "ceo@secreto.es" }] }) })).json();
    expect(lead).toEqual({ created: 1, duplicates: 0 });
    const ids = (await json<{ items: { id: string }[] }>(await s.api("/api/leads?q=secreto"))).items.map((x) => x.id);
    const b = await s.signup({ kind: "demo" });
    const asB = as(b);
    expect((await json<{ items: unknown[] }>(await asB("/api/leads?q=secreto"))).items).toEqual([]);
    expect((await asB(`/api/leads/${ids[0]}`)).status).toBe(404);
    expect((await asB("/api/workspaces/switch", { method: "POST", json: { id: s.workspaceId } })).status).toBe(404);
    const stB = await json<OfficeSnapshot>(await asB("/api/state"));
    expect(stB.mode).toBe("simulation");
  });
});

describe("equipo y roles", () => {
  it("invitación de solo lectura: puede ver pero no operar ni configurar", async () => {
    const inv = await json<{ inviteUrl: string }>(await s.api("/api/workspace/members", { method: "POST", json: { email: "lector@empresa.test", role: "viewer" } }));
    const token = inv.inviteUrl.split("/invite/")[1]!;
    expect(await json(await fetch(`${s.url}/api/invites/${token}`))).toMatchObject({ email: "lector@empresa.test", role: "viewer" });
    const v = await s.signup({ email: "lector@empresa.test", inviteToken: token });
    expect(v.workspaceId).toBe(s.workspaceId);
    const asV = as(v);
    expect((await asV("/api/state")).status).toBe(200);
    expect((await asV("/api/engine", { method: "POST", json: { action: "tick" } })).status).toBe(403);
    expect((await asV("/api/policy", { method: "PATCH", json: { dailySendCap: 10 } })).status).toBe(403);
    expect((await asV("/api/workspace/connections")).status).toBe(403);
    expect((await asV("/api/jarvis", { method: "POST", json: { message: "¿cómo vamos?" } })).status).toBe(403);
    const members = await json<{ members: { email: string; role: string }[] }>(await s.api("/api/workspace/members"));
    expect(members.members.map((m) => m.role).sort()).toEqual(["owner", "viewer"]);
  });
});

describe("facturación", () => {
  it("sin Stripe configurado, elegir plan responde con un error claro", async () => {
    const r = await s.api("/api/billing/checkout", { method: "POST", json: { plan: "starter" } });
    expect(r.status).toBe(409);
    expect((await json<{ error: string }>(r)).error).toMatch(/STRIPE_SECRET_KEY/);
  });
  it("webhook de Stripe: firma obligatoria; un evento firmado activa la suscripción (idempotente)", async () => {
    const event = { id: "evt_test_1", type: "checkout.session.completed", data: { object: { client_reference_id: s.workspaceId, customer: "cus_1", subscription: "sub_1", metadata: { workspaceId: s.workspaceId, plan: "scale" } } } };
    const payload = JSON.stringify(event);
    const post = (sig: string) => fetch(`${s.url}/api/billing/webhook`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: payload });
    expect((await post("t=1,v1=malo")).status).toBe(400);
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v1=${createHmac("sha256", STRIPE_WEBHOOK_SECRET).update(`${t}.${payload}`).digest("hex")}`;
    expect((await post(sig)).status).toBe(200);
    expect((await post(sig)).status).toBe(200);
    const me = await json<{ current: { plan: string; status: string; billing: { stripeCustomerId: string } } }>(await s.api("/api/auth/me"));
    expect(me.current).toMatchObject({ plan: "scale", status: "active", billing: { stripeCustomerId: "cus_1" } });
  });
});

describe("consola de plataforma", () => {
  it("oculta (404) para usuarios normales; el superadministrador ve empresas y puede suspender", async () => {
    expect((await s.api("/api/admin/overview")).status).toBe(404);
    const admin = await s.signup({ email: ADMIN_EMAIL, kind: "demo" });
    const o = await json<{ live: number; mrrEur: number; list: { id: string }[] }>(await as(admin)("/api/admin/overview"));
    expect(o.list.some((w) => w.id === s.workspaceId)).toBe(true);
    expect(o.mrrEur).toBeGreaterThanOrEqual(990);
    expect((await as(admin)(`/api/admin/workspaces/${s.workspaceId}`, { method: "PATCH", json: { suspended: true } })).status).toBe(200);
    const r = await s.api("/api/engine", { method: "POST", json: { action: "tick" } });
    expect(r.status).toBe(402);
    expect((await s.api("/api/state")).status).toBe(200); // leer sigue permitido
    await as(admin)(`/api/admin/workspaces/${s.workspaceId}`, { method: "PATCH", json: { suspended: false } });
    expect((await s.api("/api/engine", { method: "POST", json: { action: "tick" } })).status).toBe(200);
  });
});

describe("datos (RGPD)", () => {
  it("exportación sin secretos y baja del espacio con confirmación", async () => {
    const tmp = await s.signup({ kind: "live", company: "Temporal SL" });
    const asT = as(tmp);
    const exp = await asT("/api/workspace/export");
    expect(exp.status).toBe(200);
    const text = await exp.text();
    expect(text).not.toContain(tmp.webhookSecret);
    expect(JSON.parse(text).workspace.name).toBe("Temporal SL");
    expect((await asT("/api/workspace", { method: "DELETE", json: { confirmName: "otro" } })).status).toBe(400);
    expect((await asT("/api/workspace", { method: "DELETE", json: { confirmName: "Temporal SL" } })).status).toBe(200);
    expect((await asT("/api/state")).status).toBe(404);
  });
});

const outbox = () => {
  try {
    return readFileSync(path.join(s.dataDir, "outbox.jsonl"), "utf8").split("\n").filter(Boolean)
      .map((l) => JSON.parse(l) as { to: string; tag: string; subject: string; text: string });
  } catch { return []; }
};
const linkIn = (text: string, route: string) => text.match(new RegExp(`https?://[^\\s]+/${route}/[A-Za-z0-9_-]+`))?.[0] ?? "";

describe("emails de la plataforma", () => {
  it("el alta envía la verificación; el enlace verifica la cuenta y no se puede reutilizar", async () => {
    const mail = outbox().find((m) => m.to === s.email && m.tag === "verify")!;
    expect(mail).toBeTruthy();
    const url = linkIn(mail.text, "verify-email");
    expect(url).toContain(`${s.url}/verify-email/`);
    expect((await json<{ user: { emailVerified: boolean } }>(await s.api("/api/auth/me"))).user.emailVerified).toBe(false);
    const page = await fetch(url);
    expect(await page.text()).toContain("Email confirmado");
    expect((await json<{ user: { emailVerified: boolean } }>(await s.api("/api/auth/me"))).user.emailVerified).toBe(true);
    expect(await (await fetch(url)).text()).toContain("Enlace no válido");
  });

  it("recuperar contraseña: respuesta idéntica exista o no la cuenta; el enlace cambia la clave y cierra sesiones", async () => {
    const acc = await s.signup({ kind: "demo" });
    const r1 = await json<{ message: string }>(await s.api("/api/auth/forgot", { method: "POST", json: { email: "nadie@nada.test" }, cookie: "" }));
    const r2 = await json<{ message: string }>(await s.api("/api/auth/forgot", { method: "POST", json: { email: acc.email }, cookie: "" }));
    expect(r1).toEqual(r2);
    expect(outbox().some((m) => m.to === "nadie@nada.test")).toBe(false);
    const mail = outbox().filter((m) => m.to === acc.email && m.tag === "reset").at(-1)!;
    const token = linkIn(mail.text, "reset-password").split("/").pop()!;
    expect((await fetch(`${s.url}/reset-password/${token}`)).status).toBe(200);
    expect((await s.api("/api/auth/reset", { method: "POST", json: { token, password: "nueva-clave-segura-8" }, cookie: "" })).status).toBe(200);
    expect((await s.api("/api/auth/me", { cookie: acc.cookie })).status).toBe(401); // sesiones cerradas
    expect((await s.api("/api/auth/reset", { method: "POST", json: { token, password: "otra-clave-segura-9" }, cookie: "" })).status).toBe(400);
    await s.login(acc.email, "nueva-clave-segura-8");
    expect(outbox().filter((m) => m.to === acc.email).map((m) => m.tag)).toContain("password_changed");
  });

  it("las invitaciones se envían por email con el enlace", async () => {
    const r = await json<{ inviteUrl: string; emailed: boolean }>(await s.api("/api/workspace/members", { method: "POST", json: { email: "Nueva.Persona@Empresa.test", role: "member" } }));
    expect(r.emailed).toBe(true);
    const mail = outbox().filter((m) => m.tag === "invite").at(-1)!;
    expect(mail.to).toBe("nueva.persona@empresa.test");
    expect(mail.text).toContain(r.inviteUrl);
  });

  it("pago fallido en Stripe: email al propietario", async () => {
    const event = { id: "evt_fail_1", type: "invoice.payment_failed", data: { object: { customer: "cus_1", subscription: "sub_1" } } };
    const payload = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v1=${createHmac("sha256", STRIPE_WEBHOOK_SECRET).update(`${t}.${payload}`).digest("hex")}`;
    expect((await fetch(`${s.url}/api/billing/webhook`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": sig }, body: payload })).status).toBe(200);
    expect(outbox().filter((m) => m.tag === "payment_failed").map((m) => m.to)).toContain(s.email);
    expect((await json<{ current: { status: string } }>(await s.api("/api/auth/me"))).current.status).toBe("past_due");
  });
});

describe("uso del mes", () => {
  it("la empresa ve su uso y el límite de IA de su plan; la consola ve el uso de cada empresa", async () => {
    const u = await json<{ current: { month: string; costUsd: number }; limits: { monthlyCostUsd: number | null }; plan: { aiBudgetUsdMonth: number } }>(await s.api("/api/workspace/usage"));
    expect(u.current.month).toMatch(/^\d{4}-\d{2}$/);
    expect(u.limits.monthlyCostUsd).toBe(u.plan.aiBudgetUsdMonth);
    const admin = await s.login(ADMIN_EMAIL, s.password).catch(() => null);
    if (admin) {
      const o = await json<{ aiCostUsdMonth: number; list: { id: string; usage: { capUsd: number | null } | null }[] }>(await s.api("/api/admin/overview", { cookie: admin }));
      expect(o.list.find((w) => w.id === s.workspaceId)!.usage!.capUsd).toBe(u.plan.aiBudgetUsdMonth);
      expect(typeof o.aiCostUsdMonth).toBe("number");
    }
  });
});

describe("límite de webhooks entrantes", () => {
  it("cada espacio tiene su propio límite por minuto (429 con Retry-After)", async () => {
    const acc = await s.signup({ kind: "demo" });
    const send = () => fetch(`${s.url}/api/webhooks/${acc.workspaceId}/events`, { method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": acc.webhookSecret }, body: JSON.stringify({ type: "unsubscribe", email: "nadie@nada.test" }) });
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await send()).status);
    expect(codes.slice(0, 30).every((c) => c !== 429)).toBe(true);
    const last = await send();
    expect(last.status).toBe(429);
    expect(last.headers.get("retry-after")).toBe("60");
    // Otro espacio no se ve afectado
    expect((await fetch(`${s.url}/api/webhooks/${s.workspaceId}/events`, { method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": s.webhookSecret }, body: JSON.stringify({ type: "unsubscribe", email: "nadie@nada.test" }) })).status).not.toBe(429);
  });
});

describe("verificación en dos pasos", () => {
  it("API: activar con QR, login en dos pasos (sin cookie hasta el código) y sesiones", async () => {
    const acc = await s.signup({ kind: "demo" });
    const asA = as(acc);
    const setup = await json<{ secret: string; qr: string }>(await asA("/api/auth/2fa", { method: "POST", json: { action: "setup" } }));
    expect(setup.qr).toMatch(/^data:image\/png;base64,/);
    const step = currentStep();
    const en = await json<{ recoveryCodes: string[] }>(await asA("/api/auth/2fa", { method: "POST", json: { action: "enable", code: totpAt(setup.secret, step) } }));
    expect(en.recoveryCodes).toHaveLength(10);
    const l = await s.api("/api/auth/login", { method: "POST", json: { email: acc.email, password: acc.password }, cookie: "" });
    expect(l.headers.getSetCookie().some((c) => c.startsWith("sid="))).toBe(false);
    const { challenge } = await json<{ mfaRequired: boolean; challenge: string }>(l);
    expect((await s.api("/api/auth/2fa/verify", { method: "POST", json: { challenge, code: "000000" }, cookie: "" })).status).toBe(401);
    const v = await s.api("/api/auth/2fa/verify", { method: "POST", json: { challenge, code: totpAt(setup.secret, step + 1) }, cookie: "" });
    expect(v.status).toBe(200);
    expect(v.headers.getSetCookie().some((c) => c.startsWith("sid="))).toBe(true);
    const sessions = await json<{ current: boolean }[]>(await asA("/api/auth/sessions"));
    expect(sessions.length).toBe(2);
    expect((await json<{ closed: number }>(await asA("/api/auth/sessions", { method: "DELETE", json: { others: true } }))).closed).toBe(1);
  });
});

describe("navegador: alta completa", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it("web → registro → asistente → oficina real; ajustes y espacio de demostración", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.goto(s.url);
    await page.getByRole("link", { name: /Empieza gratis/ }).click();
    await page.waitForURL(/\/signup/);
    await page.getByLabel("Tu nombre").fill("Marta Ruiz");
    await page.getByLabel("Email de trabajo").fill("marta@clinica-norte.test");
    await page.getByLabel("Contraseña", { exact: true }).fill("clave-segura-77");
    await page.getByLabel("Empresa", { exact: true }).fill("Clínica Norte");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await page.waitForURL(/\/app\/onboarding/);
    await page.getByLabel("¿A qué sector vendes?").fill("Clínicas dentales");
    await page.getByRole("button", { name: "Siguiente" }).click();
    await page.getByRole("button", { name: "Lo haré después" }).click();
    await page.getByRole("button", { name: "Siguiente" }).click();
    await page.getByRole("button", { name: "Ir a mi oficina" }).click();
    await page.waitForURL(/\/app$/);
    await page.waitForSelector("[data-agent]");
    expect(await page.getByTestId("mode-badge").textContent()).toMatch(/REAL/);
    expect(await page.getByTestId("disconnected-banner").textContent()).toMatch(/Sin conectar: .*Email/);
    // Ajustes → conexiones con webhooks entrantes propios
    await page.getByRole("link", { name: "Ajustes" }).click();
    await page.waitForURL(/\/app\/settings/);
    await page.getByRole("tab", { name: "Conexiones" }).click();
    await expect.poll(() => page.getByTestId("inbound-events").textContent()).toMatch(/\/api\/webhooks\/w[0-9a-f]+\/events/);
    // Crear un espacio de demostración desde el selector
    await page.getByLabel("Espacio de trabajo").selectOption("__new_demo");
    await page.getByRole("button", { name: "Crear" }).click();
    await page.waitForURL(/\/app$/);
    await page.waitForSelector("[data-agent]");
    expect(await page.getByTestId("mode-badge").textContent()).toMatch(/DEMOSTRACIÓN/);
    // Salir
    await page.getByRole("button", { name: "Salir" }).click();
    await page.waitForURL(/\/login/);
    // ¿Olvidaste tu contraseña? → email → nueva contraseña → entrar
    await page.getByRole("link", { name: "¿Olvidaste tu contraseña?" }).click();
    await page.getByLabel("Email de tu cuenta").fill("marta@clinica-norte.test");
    await page.getByRole("button", { name: "Enviar enlace" }).click();
    await expect.poll(() => page.getByRole("status").textContent()).toMatch(/Si existe una cuenta/);
    const resetUrl = linkIn(outbox().filter((m) => m.to === "marta@clinica-norte.test" && m.tag === "reset").at(-1)!.text, "reset-password");
    await page.goto(resetUrl);
    await page.getByLabel("Contraseña nueva").fill("otra-clave-segura-77");
    await page.getByLabel("Repite la contraseña").fill("otra-clave-segura-77");
    await page.getByRole("button", { name: "Cambiar contraseña" }).click();
    await page.getByTestId("reset-done").click();
    await page.getByLabel("Email de trabajo").fill("marta@clinica-norte.test");
    await page.getByLabel("Contraseña", { exact: true }).fill("otra-clave-segura-77");
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.waitForURL(/\/app/);
    // Mi cuenta → activar la verificación en dos pasos → salir → entrar con código
    await page.goto(`${s.url}/app/account`);
    await page.getByRole("button", { name: "Activar" }).click();
    const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
    const st = currentStep();
    await page.getByLabel("Código de verificación").fill(totpAt(secret, st));
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect.poll(() => page.getByTestId("recovery-codes").isVisible()).toBe(true);
    await page.getByRole("button", { name: "Ya los he guardado" }).click();
    await expect.poll(() => page.getByTestId("mfa-on").isVisible()).toBe(true);
    await page.goto(`${s.url}/app`);
    await page.getByRole("button", { name: "Salir" }).click();
    await page.waitForURL(/\/login/);
    await page.getByLabel("Email de trabajo").fill("marta@clinica-norte.test");
    await page.getByLabel("Contraseña", { exact: true }).fill("otra-clave-segura-77");
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByLabel("Código de verificación").fill(totpAt(secret, st + 1));
    await page.getByRole("button", { name: "Verificar" }).click();
    await page.waitForURL(/\/app/);
    expect(errors).toEqual([]);
    await ctx.close();
  }, 90_000);
});
