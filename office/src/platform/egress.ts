// Llamadas salientes a URLs que configuran las empresas (webhooks). Protección anti-SSRF en el momento de
// conectar: se valida la IP RESUELTA y la conexión se hace a esa misma IP (sin hueco para DNS rebinding).
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";

/** ¿Dirección o nombre interno/privado? (IPv4, IPv6 y nombres reservados) */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  const v4 = h.replace(/^::ffff:/, "");
  const m = v4.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (h.includes(":")) return h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:");
  return false;
}

export const egressGuardOn = () => process.env.NODE_ENV === "production" && process.env.ALLOW_PRIVATE_WEBHOOKS !== "1";

export class EgressBlockedError extends Error {
  constructor(host: string) { super(`Destino no permitido (dirección interna): ${host}`); this.name = "EgressBlockedError"; }
}

/** lookup que rechaza IPs privadas: la conexión usa exactamente la IP validada. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = (addresses as LookupAddress[]);
    const bad = list.find((a) => isPrivateHost(a.address));
    if (bad || !list.length) return callback(new EgressBlockedError(hostname), "", 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

const MAX_BYTES = 2 * 1024 * 1024;

/**
 * POST JSON a un webhook de una empresa. Con la protección activa (producción), un nombre que resuelve a una
 * IP interna se rechaza al conectar. Límite de 2 MB de respuesta y 20 s.
 */
export function postWebhook(url: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 20_000): Promise<{ status: number; text: string }> {
  const u = new URL(url);
  if (egressGuardOn() && isPrivateHost(u.hostname)) return Promise.reject(new EgressBlockedError(u.hostname));
  const payload = Buffer.from(JSON.stringify(body));
  const mod = u.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(u, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": String(payload.length), "User-Agent": "Plataforma-Agentes/1.0", ...headers },
      ...(egressGuardOn() ? { lookup: guardedLookup } : {}),
      timeout: timeoutMs,
    }, (res) => {
      let size = 0;
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(new Error("Respuesta demasiado grande")); return; }
        chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Tiempo de espera agotado")));
    req.on("error", reject);
    req.end(payload);
  });
}
