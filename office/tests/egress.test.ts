// Anti-SSRF en el momento de conectar y límites de las llamadas salientes a webhooks de empresas.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EgressBlockedError, guardedLookup, isPrivateHost, postWebhook } from "@/platform/egress";

let server: Server;
let url = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/grande") { res.end("x".repeat(3 * 1024 * 1024)); return; }
    if (req.url === "/lento") { setTimeout(() => res.end("{}"), 3000); return; }
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ got: JSON.parse(b), auth: req.headers.authorization ?? null })); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

const withProd = async (fn: () => Promise<void>) => {
  const env = process.env as Record<string, string | undefined>;
  const prev = env.NODE_ENV;
  env.NODE_ENV = "production";
  try { await fn(); } finally { env.NODE_ENV = prev; }
};

describe("direcciones privadas", () => {
  it("clasifica IPv4, IPv6 y nombres internos", () => {
    for (const h of ["127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "[::1]", "db.internal", "printer.local"]) {
      expect(isPrivateHost(h), h).toBe(true);
    }
    for (const h of ["8.8.8.8", "172.32.0.1", "api.empresa.es", "2a00:1450::1"]) expect(isPrivateHost(h), h).toBe(false);
  });

  it("al conectar se valida la IP RESUELTA (un nombre público que apunte a una IP interna se rechaza)", async () => {
    const err = await new Promise<Error | null>((r) => guardedLookup("localhost", {}, (e) => r(e)));
    expect(err).toBeInstanceOf(EgressBlockedError);
  });
});

describe("postWebhook", () => {
  it("desarrollo: llama a webhooks locales y envía las cabeceras", async () => {
    const r = await postWebhook(`${url}/ok`, { a: 1 }, { Authorization: "Bearer t" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ got: { a: 1 }, auth: "Bearer t" });
  });

  it("producción: bloquea direcciones internas (por IP literal y por resolución)", async () => {
    await withProd(async () => {
      await expect(postWebhook(`${url}/ok`, {})).rejects.toBeInstanceOf(EgressBlockedError);
      await expect(postWebhook("http://169.254.169.254/latest/meta-data", {})).rejects.toBeInstanceOf(EgressBlockedError);
    });
  });

  it("producción con ALLOW_PRIVATE_WEBHOOKS=1 (n8n en red privada) sí permite", async () => {
    process.env.ALLOW_PRIVATE_WEBHOOKS = "1";
    try { await withProd(async () => { expect((await postWebhook(`${url}/ok`, {})).status).toBe(200); }); }
    finally { delete process.env.ALLOW_PRIVATE_WEBHOOKS; }
  });

  it("corta respuestas de más de 2 MB y las que tardan demasiado", async () => {
    await expect(postWebhook(`${url}/grande`, {})).rejects.toThrow(/demasiado grande/);
    await expect(postWebhook(`${url}/lento`, {}, {}, 500)).rejects.toThrow(/Tiempo de espera/);
  });
});
