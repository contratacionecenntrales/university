// Plataforma SaaS: alta, sesiones, roles, invitaciones, credenciales cifradas, aislamiento y modo real sin simulación.
import { beforeAll, describe, expect, it } from "vitest";

import { decryptJson, encryptJson, hashPassword, resetKeyCache, verifyPassword } from "@/platform/crypto";
import { EngineRegistry } from "@/platform/engines";
import { PLANS, workspaceUsable } from "@/platform/plans";
import { isPrivateHost, Platform, PlatformError, validUrl } from "@/platform/service";
import { MemoryPlatformPersistence, PlatformStore } from "@/platform/store";

beforeAll(() => {
  process.env.STORAGE_DRIVER = "memory";
  process.env.PLATFORM_SECRET = "x".repeat(40);
  resetKeyCache();
});

const mk = () => new Platform(new PlatformStore(new MemoryPlatformPersistence()));
const PW = "contraseña-segura-1";
let n = 0;
const email = () => `persona${++n}@empresa.es`;

async function owner(p: Platform, kind: "live" | "demo" = "live") {
  const r = await p.signup({ email: email(), name: "Ana", password: PW, company: "Clínica Sol", kind }, { ip: `10.0.0.${n}` });
  const s = (await p.session(r.token))!;
  return { ...r, s, ctx: await p.access(s, null, "owner") };
}

describe("contraseñas y cifrado", () => {
  it("scrypt verifica y rechaza", async () => {
    const h = await hashPassword(PW);
    expect(h.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword(PW, h)).toBe(true);
    expect(await verifyPassword("otra-cosa-123", h)).toBe(false);
  });
  it("AES-GCM: ida y vuelta; manipulado = error", () => {
    const blob = encryptJson({ k: "secreto" });
    expect(blob).not.toContain("secreto");
    expect(decryptJson<{ k: string }>(blob).k).toBe("secreto");
    const parts = blob.split(".");
    parts[3] = parts[3]!.slice(0, -2) + (parts[3]!.endsWith("A") ? "BB" : "AA");
    expect(() => decryptJson(parts.join("."))).toThrow();
  });
});

describe("alta y acceso", () => {
  it("alta crea usuario, espacio real en prueba de 14 días y sesión", async () => {
    const p = mk();
    const r = await owner(p);
    expect(r.workspace).toMatchObject({ kind: "live", status: "trialing", plan: "growth" });
    expect(r.s.user.email).toBe(r.user.email);
    expect(r.ctx.role).toBe("owner");
    expect(JSON.stringify(await p.store.read((d) => d.users))).not.toContain(PW);
  });

  it("validaciones: email, contraseña débil, duplicado", async () => {
    const p = mk();
    await expect(p.signup({ email: "malo", name: "A b", password: PW, company: "X y" })).rejects.toThrow(/Email/);
    await expect(p.signup({ email: email(), name: "A b", password: "corta", company: "X y" })).rejects.toThrow(/10 caracteres/);
    const e = email();
    await p.signup({ email: e, name: "A b", password: PW, company: "X y" });
    await expect(p.signup({ email: e.toUpperCase(), name: "A b", password: PW, company: "X y" })).rejects.toMatchObject({ status: 409 });
  });

  it("login: credenciales malas 401, límite de intentos 429, buenas abre sesión; logout la cierra", async () => {
    const p = mk();
    const r = await owner(p);
    await expect(p.login({ email: r.user.email, password: "mala-1234567" }, { ip: "1.1.1.1" })).rejects.toMatchObject({ status: 401 });
    const ok = await p.login({ email: r.user.email, password: PW }, { ip: "1.1.1.2" });
    expect(await p.session(ok.token!)).not.toBeNull();
    await p.logout(ok.token!);
    expect(await p.session(ok.token!)).toBeNull();
    for (let i = 0; i < 10; i++) await p.login({ email: r.user.email, password: "mala-1234567" }, { ip: "9.9.9.9" }).catch(() => undefined);
    await expect(p.login({ email: r.user.email, password: PW }, { ip: "9.9.9.9" })).rejects.toMatchObject({ status: 429 });
  });

  it("aislamiento: nadie accede a un espacio ajeno (404, sin revelar que existe)", async () => {
    const p = mk();
    const a = await owner(p);
    const b = await owner(p);
    await expect(p.access(b.s, a.workspace.id, "read")).rejects.toMatchObject({ status: 404 });
    await expect(p.switchWorkspace(b.s.session.id, b.user.id, a.workspace.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("equipo y roles", () => {
  it("invitar, aceptar con el email correcto y permisos por rol", async () => {
    const p = mk();
    const o = await owner(p);
    const token = await p.invite(o.ctx, "op@empresa.es", "member");
    expect(await p.inviteInfo(token)).toMatchObject({ workspaceName: "Clínica Sol", role: "member" });
    // Otro email no puede usar la invitación
    await expect(p.signup({ email: "intruso@x.es", name: "Intruso", password: PW, inviteToken: token })).rejects.toMatchObject({ status: 403 });
    const m = await p.signup({ email: "op@empresa.es", name: "Operador", password: PW, inviteToken: token });
    const ms = (await p.session(m.token))!;
    expect((await p.access(ms, null, "operate")).role).toBe("member");
    await expect(p.access(ms, null, "configure")).rejects.toMatchObject({ status: 403 });
    expect(await p.inviteInfo(token)).toBeNull(); // un solo uso
  });

  it("solo el propietario invita administradores; siempre queda un propietario", async () => {
    const p = mk();
    const o = await owner(p);
    const t = await p.invite(o.ctx, "adm@empresa.es", "admin");
    const a = await p.signup({ email: "adm@empresa.es", name: "Admin", password: PW, inviteToken: t });
    const actx = await p.access((await p.session(a.token))!, null, "configure");
    await expect(p.invite(actx, "otro@empresa.es", "admin")).rejects.toMatchObject({ status: 403 });
    await expect(p.setRole(actx, o.user.id, "member")).rejects.toMatchObject({ status: 403 });
    await expect(p.setRole(o.ctx, o.user.id, "admin")).rejects.toMatchObject({ status: 409 });
    await expect(p.removeMember(o.ctx, o.user.id)).rejects.toMatchObject({ status: 409 });
  });

  it("límite de usuarios del plan", async () => {
    const p = mk();
    const o = await owner(p);
    await p.setSubscription(o.workspace.id, { plan: "starter", status: "active" }, null, "test");
    const ctx = await p.access(o.s, null, "configure");
    await p.invite(ctx, "a1@e.es", "member");
    await p.invite(ctx, "a2@e.es", "member");
    await expect(p.invite(ctx, "a3@e.es", "member")).rejects.toMatchObject({ status: 402 });
    expect(PLANS.starter.seats).toBe(3);
  });
});

describe("suscripción", () => {
  it("prueba caducada: se puede leer pero no operar (402); suspensión bloquea", async () => {
    const p = mk();
    const o = await owner(p);
    await p.setSubscription(o.workspace.id, { trialEndsAt: new Date(Date.now() - 1000).toISOString() }, null, "test");
    await expect(p.access(o.s, null, "operate")).rejects.toMatchObject({ status: 402 });
    expect((await p.access(o.s, null, "read")).role).toBe("owner");
    expect((await p.access(o.s, null, "billing")).role).toBe("owner");
    await p.setSubscription(o.workspace.id, { status: "active" }, null, "test");
    expect((await p.access(o.s, null, "operate")).role).toBe("owner");
    await p.suspend("admin", o.workspace.id, true);
    await expect(p.access(o.s, null, "operate")).rejects.toThrow(/suspendido/);
  });
  it("los espacios de demostración siempre se pueden usar", () => {
    expect(workspaceUsable({ kind: "demo", suspended: false, status: "canceled", trialEndsAt: null } as never).ok).toBe(true);
  });
});

describe("credenciales", () => {
  it("se guardan cifradas, se muestran enmascaradas y respetan los canales del plan", async () => {
    const p = mk();
    const o = await owner(p);
    const ctx = await p.access(o.s, null, "configure");
    await p.saveCredentials(ctx, { emailWebhookUrl: "https://n8n.empresa.es/webhook/email", outboundToken: "tok-1234567890" });
    const raw = await p.store.read((d) => d.credentials[o.workspace.id]!);
    expect(raw).not.toContain("tok-1234567890");
    expect(await p.credentialsView(o.workspace.id)).toMatchObject({ emailWebhookUrl: "https://n8n.empresa.es/webhook/email", outboundToken: "••••7890" });
    // Reenviar el valor enmascarado no lo cambia; "" lo borra
    await p.saveCredentials(ctx, { outboundToken: "••••7890" });
    expect((await p.credentials(o.workspace.id)).outboundToken).toBe("tok-1234567890");
    await p.saveCredentials(ctx, { outboundToken: "" });
    expect((await p.credentials(o.workspace.id)).outboundToken).toBeUndefined();
    await p.setSubscription(o.workspace.id, { plan: "starter", status: "active" }, null, "test");
    const c2 = await p.access(o.s, null, "configure");
    await expect(p.saveCredentials(c2, { voiceWebhookUrl: "https://voz.example.com/h" })).rejects.toMatchObject({ status: 402 });
    await expect(p.saveCredentials(c2, { metaAccount: { ad_account_id: "act_1" } })).rejects.toMatchObject({ status: 402 });
  });

  it("cuenta de Meta: formato y nunca la configuración del autopiloto", async () => {
    const p = mk();
    const o = await owner(p);
    const ctx = await p.access(o.s, null, "configure");
    await expect(p.saveCredentials(ctx, { metaAccount: "{no json" })).rejects.toThrow(/JSON/);
    await expect(p.saveCredentials(ctx, { metaAccount: { ad_account_id: "123" } })).rejects.toThrow(/act_/);
    await expect(p.saveCredentials(ctx, { metaAccount: { ad_account_id: "act_1", autopilot: { enabled: true } } })).rejects.toThrow(/autopiloto/);
  });

  it("los espacios de demostración no guardan credenciales", async () => {
    const p = mk();
    const o = await owner(p, "demo");
    await expect(p.saveCredentials(await p.access(o.s, null, "configure"), { emailWebhookUrl: "https://x.es" })).rejects.toMatchObject({ status: 409 });
  });

  it("URLs: en producción solo https y nunca direcciones internas", () => {
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      expect(() => validUrl("http://n8n.empresa.es/x", "f")).toThrow(/https/);
      for (const u of ["https://localhost/x", "https://127.0.0.1/x", "https://169.254.169.254/latest", "https://10.1.2.3/", "https://[::1]/", "https://db.internal/"]) {
        expect(() => validUrl(u, "f"), u).toThrow(/internas/);
      }
      expect(validUrl("https://n8n.empresa.es/webhook/x", "f")).toBe("https://n8n.empresa.es/webhook/x");
      expect(() => validUrl("https://user:pw@n8n.empresa.es/", "f")).toThrow(/usuario/);
    } finally { env.NODE_ENV = prev; }
    expect(isPrivateHost("192.168.1.5")).toBe(true);
    expect(isPrivateHost("api.empresa.es")).toBe(false);
  });
});

describe("motores por espacio de trabajo", () => {
  it("datos aislados; real sin datos simulados y agentes esperando conexión; demo simulado", async () => {
    const p = mk();
    const reg = new EngineRegistry(p);
    const live = await owner(p, "live");
    const demo = await owner(p, "demo");
    const el = await reg.get(live.workspace);
    const ed = await reg.get(demo.workspace);
    expect(el).not.toBe(ed);
    expect(el.mode).toBe("live");
    await el.runTicks(5);
    await ed.runTicks(30);
    const dl = await el.store.read((d) => structuredClone(d));
    const dd = await ed.store.read((d) => structuredClone(d));
    expect(dl.sources).toEqual([]);
    expect(dl.leads).toEqual([]);
    expect(dd.leads.length).toBeGreaterThan(0);
    expect(dl.agents.find((a) => a.id === "sequencer")!.currentTask).toMatch(/Esperando conexión: Email/);
    expect(dl.agents.every((a) => a.metrics.errorsTotal === 0)).toBe(true);
    const st = (await el.snapshot()).connectors;
    expect(st.find((c) => c.id === "email")!.mode).toBe("off");
    expect((await ed.snapshot()).connectors.every((c) => c.mode === "mock")).toBe(true);
  });

  it("el plan limita los envíos diarios; las credenciales activan el canal y la fuente", async () => {
    const p = mk();
    const reg = new EngineRegistry(p);
    const o = await owner(p);
    await p.setSubscription(o.workspace.id, { plan: "starter", status: "active" }, null, "test");
    const ws = await p.store.read((d) => d.workspaces.find((w) => w.id === o.workspace.id)!);
    const e = await reg.get(ws);
    expect(await e.store.read((d) => d.policy.dailySendCap)).toBeLessThanOrEqual(PLANS.starter.maxDailySends);
    await expect(e.setPolicy({ dailySendCap: 5000 })).rejects.toThrow(/como máximo 100/);
    await p.saveCredentials(await p.access(o.s, null, "configure"), { leadsWebhookUrl: "https://n8n.empresa.es/leads" });
    await reg.refresh(o.workspace.id);
    expect((await e.snapshot()).connectors.find((c) => c.id === "leads")!.mode).toBe("live");
    expect(await e.store.read((d) => d.sources.map((s) => s.id))).toEqual(["principal"]);
  });

  it("baja del espacio: se borran datos, miembros y credenciales", async () => {
    const p = mk();
    const reg = new EngineRegistry(p);
    const o = await owner(p);
    await reg.get(o.workspace);
    await expect(p.deleteWorkspace(o.ctx, "otro nombre")).rejects.toBeInstanceOf(PlatformError);
    await p.deleteWorkspace(o.ctx, "Clínica Sol");
    await reg.drop(o.workspace.id);
    expect(await p.store.read((d) => [d.workspaces.length, d.memberships.length, Object.keys(d.credentials).length])).toEqual([0, 0, 0]);
    expect(reg.loaded()).toEqual([]);
  });
});
