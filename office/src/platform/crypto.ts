// Criptografía de la plataforma: contraseñas (scrypt), tokens de sesión e invitación y cifrado de credenciales.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { dataDir } from "@/db/adapters";

const scrypt = promisify(scryptCb) as (pw: string | Buffer, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const MIN_PASSWORD = 10;

export function passwordProblem(pw: string): string | null {
  if (pw.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`;
  if (pw.length > 200) return "Contraseña demasiado larga";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return "Usa letras y números en la contraseña";
  return null;
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw.normalize("NFKC"), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, hashB64] = stored.split("$");
  if (alg !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64url");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(saltB64, "base64url"), expected.length,
    { N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Hash ficticio para igualar el tiempo de respuesta cuando el usuario no existe (evita enumerar emails). */
export const DUMMY_HASH = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$" + "A".repeat(86);

export const newToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newId = (prefix: string) => `${prefix}${randomBytes(9).toString("hex")}`;

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// ------------------------------------------------------------------ cifrado de credenciales

let cachedKey: Buffer | null = null;

/**
 * Clave maestra: PLATFORM_SECRET (obligatoria en producción). En desarrollo se genera una y se guarda
 * en DATA_DIR/.platform-secret con permisos 600, para que las credenciales sobrevivan a reinicios.
 */
function masterKey(): Buffer {
  if (cachedKey) return cachedKey;
  let secret = process.env.PLATFORM_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEV_SECRET !== "1") {
      throw new Error("Falta PLATFORM_SECRET: es obligatoria en producción para cifrar las credenciales");
    }
    const file = path.join(dataDir(), ".platform-secret");
    try { secret = readFileSync(file, "utf8").trim(); } catch {
      secret = randomBytes(32).toString("hex");
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, secret, { mode: 0o600 });
    }
  }
  if (secret.length < 32) throw new Error("PLATFORM_SECRET debe tener al menos 32 caracteres");
  cachedKey = createHash("sha256").update(`credenciales:${secret}`).digest();
  return cachedKey;
}

export function encryptJson(value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", masterKey(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${enc.toString("base64url")}`;
}

export function decryptJson<T>(blob: string): T {
  const [v, iv, tag, data] = blob.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Credenciales con formato desconocido");
  const d = createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8")) as T;
}

/** Solo para pruebas: olvida la clave en caché tras cambiar PLATFORM_SECRET. */
export function resetKeyCache() { cachedKey = null; }

/** Muestra solo el final de un secreto: "••••abcd". */
export function mask(v: string | undefined): string | undefined {
  if (!v) return undefined;
  return v.length <= 8 ? "••••" : `••••${v.slice(-4)}`;
}
