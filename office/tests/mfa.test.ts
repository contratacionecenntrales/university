// Verificación en dos pasos (TOTP) y gestión de sesiones.
import { beforeAll, describe, expect, it } from "vitest";

import { resetKeyCache } from "@/platform/crypto";
import { Platform } from "@/platform/service";
import { MemoryPlatformPersistence, PlatformStore } from "@/platform/store";
import { base32Decode, base32Encode, currentStep, totpAt, verifyTotp } from "@/platform/totp";

beforeAll(() => { process.env.STORAGE_DRIVER = "memory"; process.env.PLATFORM_SECRET = "m".repeat(40); resetKeyCache(); });
const PW = "contraseña-segura-1";
let n = 0;
const mk = () => new Platform(new PlatformStore(new MemoryPlatformPersistence()));

describe("TOTP", () => {
  it("vector oficial RFC 6238 (SHA1, T=59 s) y base32 de ida y vuelta", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(totpAt(secret, Math.floor(59 / 30))).toBe("287082");
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
  });
  it("acepta ±1 paso, rechaza más desfase, formatos raros y la reutilización", () => {
    const s = base32Encode(Buffer.from("abcdefghijabcdefghij"));
    const now = Date.now();
    const step = currentStep(now);
    expect(verifyTotp(s, totpAt(s, step), null, now)).toBe(step);
    expect(verifyTotp(s, totpAt(s, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(s, totpAt(s, step - 3), null, now)).toBeNull();
    expect(verifyTotp(s, "12345", null, now)).toBeNull();
    expect(verifyTotp(s, totpAt(s, step), step, now)).toBeNull(); // ya usado
  });
});

async function withMfa(p: Platform) {
  const email = `mfa${++n}@empresa.test`;
  const r = await p.signup({ email, name: "Ana", password: PW, company: "Clínica", kind: "live" }, { ip: `10.9.0.${n}` });
  const setup = await p.mfaSetup(r.user.id, "Atlas IA");
  expect(setup.url).toMatch(/^otpauth:\/\/totp\/Atlas%20IA%3Amfa\d+%40empresa\.test\?secret=/);
  await expect(p.mfaEnable(r.user.id, "000000")).rejects.toThrow(/incorrecto/);
  const step = currentStep();
  const { recoveryCodes } = await p.mfaEnable(r.user.id, totpAt(setup.secret, step));
  return { ...r, email, secret: setup.secret, recoveryCodes, step };
}

describe("2FA en el login", () => {
  it("con 2FA, la contraseña sola no abre sesión; el código sí, una única vez", async () => {
    const p = mk();
    const u = await withMfa(p);
    expect(u.recoveryCodes).toHaveLength(10);
    expect(JSON.stringify(await p.store.read((d) => d.users))).not.toContain(u.secret); // secreto cifrado
    const l = await p.login({ email: u.email, password: PW }, { ip: "1.1.1.1" });
    expect(l).toMatchObject({ mfaRequired: true, token: null });
    await expect(p.completeMfa(l.challenge!, "000000", { ip: "1.1.1.1" })).rejects.toMatchObject({ status: 401 });
    // El código usado al activar ya no vale; el siguiente paso sí
    await expect(p.completeMfa(l.challenge!, totpAt(u.secret, u.step), { ip: "1.1.1.1" })).rejects.toMatchObject({ status: 401 });
    const ok = await p.completeMfa(l.challenge!, totpAt(u.secret, u.step + 1), { ip: "1.1.1.1" });
    expect((await p.session(ok.token))!.user.mfaEnabled).toBe(true);
    // El reto es de un solo uso
    await expect(p.completeMfa(l.challenge!, totpAt(u.secret, u.step + 1), { ip: "1.1.1.1" })).rejects.toMatchObject({ status: 401 });
  });

  it("códigos de recuperación: cada uno sirve una vez", async () => {
    const p = mk();
    const u = await withMfa(p);
    const l1 = await p.login({ email: u.email, password: PW }, { ip: "2.2.2.1" });
    expect((await p.completeMfa(l1.challenge!, u.recoveryCodes[0]!.toUpperCase(), { ip: "2.2.2.1" })).token).toBeTruthy();
    const l2 = await p.login({ email: u.email, password: PW }, { ip: "2.2.2.2" });
    await expect(p.completeMfa(l2.challenge!, u.recoveryCodes[0]!, { ip: "2.2.2.2" })).rejects.toMatchObject({ status: 401 });
  });

  it("límite de intentos del segundo paso", async () => {
    const p = mk();
    const u = await withMfa(p);
    const l = await p.login({ email: u.email, password: PW }, { ip: "3.3.3.3" });
    for (let i = 0; i < 6; i++) await p.completeMfa(l.challenge!, "111111", { ip: "3.3.3.3" }).catch(() => undefined);
    await expect(p.completeMfa(l.challenge!, totpAt(u.secret, u.step + 1), { ip: "3.3.3.3" })).rejects.toMatchObject({ status: 429 });
  });

  it("desactivar exige contraseña y código", async () => {
    const p = mk();
    const u = await withMfa(p);
    await expect(p.mfaDisable(u.user.id, "mala-clave-9", totpAt(u.secret, u.step + 1))).rejects.toMatchObject({ status: 401 });
    await expect(p.mfaDisable(u.user.id, PW, "000000")).rejects.toMatchObject({ status: 401 });
    await p.mfaDisable(u.user.id, PW, u.recoveryCodes[1]!);
    expect((await p.login({ email: u.email, password: PW }, { ip: "4.4.4.4" })).mfaRequired).toBe(false);
  });
});

describe("sesiones", () => {
  it("lista con la actual marcada, cierra una concreta y todas las demás", async () => {
    const p = mk();
    const r = await p.signup({ email: `ses${++n}@empresa.test`, name: "Ana", password: PW, company: "X y", kind: "live" }, { ip: "5.5.5.5", userAgent: "Mozilla/5.0 (Macintosh; Mac OS X) Chrome/130" });
    const cur = (await p.session(r.token))!.session.id;
    const a = await p.login({ email: r.user.email, password: PW }, { ip: "6.6.6.6" });
    const b = await p.login({ email: r.user.email, password: PW }, { ip: "7.7.7.7" });
    let list = await p.sessionsOf(r.user.id, cur);
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    const aId = list.find((s) => s.ip === "6.6.6.6")!.id;
    expect(await p.revokeSessions(r.user.id, cur, { id: aId })).toBe(1);
    expect(await p.session(a.token!)).toBeNull();
    await expect(p.revokeSessions(r.user.id, cur, { id: "noexiste1234" })).rejects.toMatchObject({ status: 404 });
    expect(await p.revokeSessions(r.user.id, cur, { others: true })).toBe(1);
    expect(await p.session(b.token!)).toBeNull();
    list = await p.sessionsOf(r.user.id, cur);
    expect(list.map((s) => s.current)).toEqual([true]);
  });
});
