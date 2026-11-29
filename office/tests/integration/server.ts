// Arranca el servidor Next.js de producción en un puerto libre para las pruebas de integración.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

export interface TestServer {
  url: string;
  dataFile: string;
  stop(): Promise<void>;
  /** fetch con autenticación básica del panel. */
  api(p: string, init?: RequestInit & { json?: unknown }): Promise<Response>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
}

export const ADMIN = { user: "admin", password: "pa:ss" }; // con ":" a propósito
export const SECRET = "secreto-webhook";

export async function startServer(opts: { dataFile?: string; env?: Record<string, string> } = {}): Promise<TestServer> {
  const port = await freePort();
  const dataFile = opts.dataFile ?? path.join(mkdtempSync(path.join(tmpdir(), "office-int-")), "office.json");
  const child: ChildProcess = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: process.cwd(),
    env: {
      ...process.env, NEXT_TELEMETRY_DISABLED: "1", DATA_FILE: dataFile, OFFICE_MODE: "simulation",
      OFFICE_ADMIN_USER: ADMIN.user, OFFICE_ADMIN_PASSWORD: ADMIN.password, WEBHOOK_SECRET: SECRET, ...(opts.env ?? {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  child.stdout?.on("data", (c) => (log += c));
  child.stderr?.on("data", (c) => (log += c));
  const url = `http://127.0.0.1:${port}`;
  const auth = "Basic " + Buffer.from(`${ADMIN.user}:${ADMIN.password}`).toString("base64");
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${url}/api/state`, { headers: { authorization: auth } });
      if (r.ok) break;
    } catch { /* aún arrancando */ }
    if (child.exitCode !== null) throw new Error(`El servidor terminó: ${log}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  return {
    url, dataFile,
    api: (p, init = {}) => {
      const { json, headers, ...rest } = init;
      return fetch(`${url}${p}`, {
        ...rest,
        headers: { authorization: auth, ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(headers as Record<string, string> ?? {}) },
        body: json !== undefined ? JSON.stringify(json) : rest.body,
      });
    },
    stop: () => new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      try { process.kill(-child.pid!, "SIGTERM"); } catch { child.kill("SIGTERM"); }
      setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* ya terminó */ } }, 5000);
    }),
  };
}
