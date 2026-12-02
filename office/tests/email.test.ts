// Emails de la plataforma: plantillas, proveedores (registro, Resend y SMTP reales contra servidores falsos)
// y flujos de cuenta (verificación, recuperación, avisos de facturación).
import { mkdtempSync } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createServer as createTcp, type Server as TcpServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { resetKeyCache } from "@/platform/crypto";
import { readOutbox, sendMail } from "@/platform/email";
import { templates } from "@/platform/email-templates";
import { runBillingNotices } from "@/platform/notify";
import { Platform } from "@/platform/service";
import { MemoryPlatformPersistence, PlatformStore } from "@/platform/store";

const PW = "contraseña-segura-1";
let n = 0;

beforeAll(() => {
  process.env.STORAGE_DRIVER = "memory";
  process.env.PLATFORM_SECRET = "y".repeat(40);
  resetKeyCache();
});
beforeEach(() => {
  process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "mail-"));
  process.env.EMAIL_PROVIDER = "log";
});

const mk = () => new Platform(new PlatformStore(new MemoryPlatformPersistence()));

describe("plantillas", () => {
  it("escapan HTML, llevan versión de texto con el enlace y no permiten saltos de línea en el asunto", () => {
    const m = templates.invite("a@b.es", "<script>x</script>", "Clínica \"Sol\"", "operador", "https://app.example/invite/abc");
    expect(m.html).not.toContain("<script>x</script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.text).toContain("https://app.example/invite/abc");
    expect(m.tag).toBe("invite");
    for (const t of [templates.verify("a@b.es", "Ana", "u"), templates.reset("a@b.es", "Ana", "u"), templates.trialEnding("a@b.es", "X", 3, "u"),
      templates.trialEnded("a@b.es", "X", "u"), templates.paymentFailed("a@b.es", "X", "u"), templates.passwordChanged("a@b.es", "Ana")]) {
      expect(t.subject.length).toBeGreaterThan(5);
      expect(t.html).toMatch(/^<!doctype html>/);
    }
  });
});

describe("proveedores", () => {
  it("log: guarda en el buzón local y no envía nada", async () => {
    expect(await sendMail(templates.verify("ana@empresa.es", "Ana", "https://x/v/1"))).toBe(true);
    const out = await readOutbox();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ to: "ana@empresa.es", tag: "verify" });
  });

  describe("Resend", () => {
    let server: Server;
    const got: { auth?: string; body: Record<string, unknown> }[] = [];
    let status = 200;
    beforeAll(async () => {
      server = createHttp((req, res) => {
        let b = "";
        req.on("data", (c) => (b += c));
        req.on("end", () => { got.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.statusCode = status; res.end(JSON.stringify({ id: "em_1" })); });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      process.env.RESEND_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => { server.close(); delete process.env.RESEND_API_URL; });

    it("envía por la API con la clave y el remitente; un fallo devuelve false sin romper nada", async () => {
      process.env.EMAIL_PROVIDER = "resend";
      process.env.RESEND_API_KEY = "re_test_123";
      process.env.EMAIL_FROM = "Atlas <no-reply@atlas.test>";
      expect(await sendMail(templates.reset("ana@empresa.es", "Ana", "https://x/r/1"))).toBe(true);
      expect(got[0]!.auth).toBe("Bearer re_test_123");
      expect(got[0]!.body).toMatchObject({ from: "Atlas <no-reply@atlas.test>", to: ["ana@empresa.es"] });
      expect(String(got[0]!.body.text)).toContain("https://x/r/1");
      status = 500;
      expect(await sendMail(templates.reset("ana@empresa.es", "Ana", "https://x/r/1"))).toBe(false);
      delete process.env.RESEND_API_KEY;
    });
  });

  describe("SMTP (nodemailer contra un servidor SMTP falso)", () => {
    let smtp: TcpServer;
    const messages: string[] = [];
    beforeAll(async () => {
      smtp = createTcp((sock) => {
        let data = false;
        let buf = "";
        sock.write("220 falso ESMTP\r\n");
        sock.on("data", (chunk) => {
          buf += chunk.toString();
          let i: number;
          while (data ? (i = buf.indexOf("\r\n.\r\n")) >= 0 : (i = buf.indexOf("\r\n")) >= 0) {
            if (data) { messages.push(buf.slice(0, i)); buf = buf.slice(i + 5); data = false; sock.write("250 OK encolado\r\n"); continue; }
            const line = buf.slice(0, i); buf = buf.slice(i + 2);
            const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === "EHLO" || cmd === "HELO") sock.write("250-falso\r\n250 8BITMIME\r\n");
            else if (cmd === "DATA") { data = true; sock.write("354 adelante\r\n"); }
            else if (cmd === "QUIT") { sock.end("221 adiós\r\n"); }
            else sock.write("250 OK\r\n");
          }
        });
      });
      await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
    });
    afterAll(() => { smtp.close(); });

    it("entrega el mensaje con remitente, asunto saneado y las dos versiones", async () => {
      process.env.EMAIL_PROVIDER = "smtp";
      process.env.SMTP_HOST = "127.0.0.1";
      process.env.SMTP_PORT = String((smtp.address() as AddressInfo).port);
      process.env.EMAIL_FROM = "Atlas <no-reply@atlas.test>";
      const m = templates.invite("op@empresa.es", "Ana", "Clínica Sol", "operador", "https://app.example/invite/zz");
      expect(await sendMail({ ...m, subject: "Hola\r\nBcc: victima@x.es" })).toBe(true);
      const raw = messages.at(-1)!;
      expect(raw).toMatch(/^From: Atlas <no-reply@atlas\.test>/m);
      expect(raw).toMatch(/^To: op@empresa\.es/m);
      expect(raw).not.toMatch(/^Bcc:/m); // sin inyección de cabeceras
      expect(raw).toContain("text/html");
      expect(raw).toContain("text/plain");
    });
  });
});

describe("flujos de cuenta", () => {
  const signup = (p: Platform, extra: Record<string, unknown> = {}) =>
    p.signup({ email: `p${++n}@empresa.test`, name: "Ana Ruiz", password: PW, company: "Clínica Sol", kind: "live", ...extra }, { ip: `10.1.0.${n}` });

  it("verificación: el alta devuelve un token; un solo uso; el usuario queda verificado", async () => {
    const p = mk();
    const r = await signup(p);
    expect(r.user.emailVerified).toBe(false);
    expect(r.verifyToken).toBeTruthy();
    expect(await p.verifyEmail(r.verifyToken!)).toMatchObject({ ok: true });
    expect(await p.verifyEmail(r.verifyToken!)).toEqual({ ok: false });
    expect((await p.session(r.token))!.user.emailVerified).toBe(true);
    expect(await p.requestEmailVerification(r.user.id)).toBeNull(); // ya verificado
  });

  it("quien entra por invitación queda verificado", async () => {
    const p = mk();
    const o = await signup(p);
    const ctx = await p.access((await p.session(o.token))!, null, "configure");
    const t = await p.invite(ctx, "inv@empresa.test", "member");
    const m = await p.signup({ email: "inv@empresa.test", name: "Invitado", password: PW, inviteToken: t });
    expect(m.user.emailVerified).toBe(true);
    expect(m.verifyToken).toBeNull();
  });

  it("recuperación: enlace de un solo uso, cambia la contraseña y cierra TODAS las sesiones", async () => {
    const p = mk();
    const r = await signup(p);
    const other = await p.login({ email: r.user.email, password: PW }, { ip: "2.2.2.2" });
    const req = await p.requestPasswordReset(r.user.email.toUpperCase(), { ip: "3.3.3.3" });
    expect(req).toBeTruthy();
    expect(await p.resetTokenValid(req!.token)).toBe(true);
    await expect(p.resetPassword(req!.token, "corta")).rejects.toThrow(/10 caracteres/);
    await p.resetPassword(req!.token, "nueva-clave-segura-2");
    expect(await p.session(r.token)).toBeNull();
    expect(await p.session(other.token!)).toBeNull();
    await expect(p.resetPassword(req!.token, "otra-clave-segura-3")).rejects.toThrow(/no es válido/);
    await expect(p.login({ email: r.user.email, password: PW }, { ip: "4.4.4.4" })).rejects.toMatchObject({ status: 401 });
    expect((await p.login({ email: r.user.email, password: "nueva-clave-segura-2" }, { ip: "4.4.4.5" })).user!.emailVerified).toBe(true);
  });

  it("recuperación: email inexistente no revela nada; un enlace nuevo anula el anterior; límite silencioso", async () => {
    const p = mk();
    expect(await p.requestPasswordReset("nadie@x.es")).toBeNull();
    const r = await signup(p);
    const a = await p.requestPasswordReset(r.user.email, { ip: "5.5.5.5" });
    const b = await p.requestPasswordReset(r.user.email, { ip: "5.5.5.6" });
    expect(await p.resetTokenValid(a!.token)).toBe(false);
    expect(await p.resetTokenValid(b!.token)).toBe(true);
    for (let i = 0; i < 6; i++) await p.requestPasswordReset(r.user.email, { ip: "6.6.6.6" });
    expect(await p.requestPasswordReset(r.user.email, { ip: "6.6.6.7" })).toBeNull();
  });

  it("avisos de facturación: fin de prueba en ≤3 días y prueba terminada, una sola vez cada uno", async () => {
    const p = mk();
    const r = await signup(p);
    const ws = r.workspace.id;
    await p.setSubscription(ws, { trialEndsAt: new Date(Date.now() + 2 * 86_400_000 + 1000).toISOString() }, null, "test");
    expect(await runBillingNotices(p, "https://app.example")).toBe(1);
    expect(await runBillingNotices(p, "https://app.example")).toBe(0);
    let out = await readOutbox();
    expect(out.at(-1)).toMatchObject({ to: r.user.email, tag: "trial_ending" });
    expect(out.at(-1)!.subject).toMatch(/3 días/);
    expect(out.at(-1)!.text).toContain("https://app.example/app/settings?tab=billing");
    await p.setSubscription(ws, { trialEndsAt: new Date(Date.now() - 1000).toISOString() }, null, "test");
    expect(await runBillingNotices(p, "https://app.example")).toBe(1);
    expect(await runBillingNotices(p, "https://app.example")).toBe(0);
    out = await readOutbox();
    expect(out.at(-1)).toMatchObject({ tag: "trial_ended" });
    // Suscripción activa: sin avisos
    const r2 = await signup(p);
    await p.setSubscription(r2.workspace.id, { status: "active", trialEndsAt: new Date(Date.now() + 86_400_000).toISOString() }, null, "test");
    expect(await runBillingNotices(p, "https://app.example")).toBe(0);
  });
});

describe("URL pública de los enlaces", () => {
  it("PUBLIC_URL manda; si no, el host real de la petición; nunca un host manipulado", async () => {
    const { publicOrigin } = await import("@/platform/notify");
    const req = (h: Record<string, string>) => new Request("http://localhost:3000/api/x", { headers: h });
    process.env.PUBLIC_URL = "https://app.atlas.test/";
    expect(publicOrigin(req({ host: "otro.test" }))).toBe("https://app.atlas.test");
    delete process.env.PUBLIC_URL;
    expect(publicOrigin(req({ host: "127.0.0.1:4000" }))).toBe("http://127.0.0.1:4000");
    expect(publicOrigin(req({ host: "app.cliente.es", "x-forwarded-proto": "https" }))).toBe("https://app.cliente.es");
    expect(publicOrigin(req({ host: "evil.test/<script>" }))).toBe("http://localhost:3000");
  });
});

describe("enlaces de email en producción", () => {
  it("sin PUBLIC_URL no se construyen enlaces desde la cabecera Host (evita el envenenamiento del enlace de recuperación)", async () => {
    const { emailOrigin } = await import("@/platform/notify");
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    delete env.PUBLIC_URL;
    env.NODE_ENV = "production";
    try {
      expect(() => emailOrigin(new Request("http://localhost/x", { headers: { host: "atacante.test" } }))).toThrow(/PUBLIC_URL/);
      env.PUBLIC_URL = "https://app.atlas.test";
      expect(emailOrigin(new Request("http://localhost/x", { headers: { host: "atacante.test" } }))).toBe("https://app.atlas.test");
    } finally { env.NODE_ENV = prev; delete env.PUBLIC_URL; }
  });
});

