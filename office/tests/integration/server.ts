// Arranca el servidor Next.js de producción en un puerto libre para las pruebas de integración
// y crea una cuenta con un espacio de trabajo (sesión por cookie).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

export interface Account {
  email: string;
  password: string;
  cookie: string;
  workspaceId: string;
  webhookSecret: string;
}

export interface TestServer extends Account {
  url: string;
  dataDir: string;
  stop(): Promise<void>;
  /** fetch con la sesión de la cuenta principal (cookie + mismo origen). */
  api(p: string, init?: RequestInit & { json?: unknown; cookie?: string }): Promise<Response>;
  /** Crea otra cuenta (con su propio espacio). */
  signup(opts?: { kind?: "live" | "demo"; email?: string; company?: string; inviteToken?: string }): Promise<Account>;
  login(email: string, password: string): Promise<string>;
}

export const PASSWORD = "clave-de-pruebas-1";
export const ADMIN_EMAIL = "admin@plataforma.test";
export const STRIPE_WEBHOOK_SECRET = "whsec_pruebas";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
}

let counter = 0;

export async function startServer(opts: { dataDir?: string; env?: Record<string, string>; kind?: "live" | "demo"; account?: { email: string; password: string } } = {}): Promise<TestServer> {
  const port = await freePort();
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(tmpdir(), "office-int-"));
  const child: ChildProcess = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: process.cwd(),
    env: {
      ...process.env, NEXT_TELEMETRY_DISABLED: "1", DATA_DIR: dataDir, DATA_FILE: "", STORAGE_DRIVER: "json",
      PLATFORM_SECRET: "s".repeat(48), PLATFORM_ADMIN_EMAILS: ADMIN_EMAIL, STRIPE_WEBHOOK_SECRET, EMAIL_PROVIDER: "log",
      PUBLIC_URL: `http://127.0.0.1:${port}`, ...(opts.env ?? {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  child.stdout?.on("data", (c) => (log += c));
  child.stderr?.on("data", (c) => (log += c));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${url}/api/health`)).ok) break; } catch { /* aún arrancando */ }
    if (child.exitCode !== null) throw new Error(`El servidor terminó: ${log}`);
    await new Promise((r) => setTimeout(r, 300));
  }

  const raw = (p: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) => {
    const { json, headers, cookie, ...rest } = init;
    return fetch(`${url}${p}`, {
      ...rest,
      redirect: "manual",
      headers: {
        origin: url,
        ...(cookie ? { cookie } : {}),
        ...(json !== undefined ? { "content-type": "application/json" } : {}),
        ...(headers as Record<string, string> ?? {}),
      },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  };
  const sid = (r: Response) => {
    const c = r.headers.getSetCookie().find((x) => x.startsWith("sid="));
    if (!c) throw new Error(`Sin cookie de sesión (${r.status})`);
    return c.split(";")[0]!;
  };
  const login = async (email: string, password: string) => {
    const r = await raw("/api/auth/login", { method: "POST", json: { email, password } });
    if (!r.ok) throw new Error(`login ${r.status}: ${await r.text()}`);
    return sid(r);
  };
  const signup: TestServer["signup"] = async (o = {}) => {
    const email = o.email ?? `usuario${++counter}-${port}@empresa.test`;
    const r = await raw("/api/auth/signup", { method: "POST", json: {
      email, name: "Persona de pruebas", password: PASSWORD, acceptTerms: true,
      ...(o.inviteToken ? { inviteToken: o.inviteToken } : { company: o.company ?? "Empresa de pruebas", kind: o.kind ?? "demo" }) } });
    if (!r.ok) throw new Error(`signup ${r.status}: ${await r.text()}`);
    const cookie = sid(r);
    const conn = await (await raw("/api/workspace/connections", { cookie })).json() as { inbound?: { events: string; secret: string } };
    const me = await (await raw("/api/auth/me", { cookie })).json() as { current: { id: string } };
    return { email, password: PASSWORD, cookie, workspaceId: me.current.id, webhookSecret: conn.inbound?.secret ?? "" };
  };

  let main: Account;
  if (opts.account) {
    const cookie = await login(opts.account.email, opts.account.password);
    const me = await (await raw("/api/auth/me", { cookie })).json() as { current: { id: string } };
    const conn = await (await raw("/api/workspace/connections", { cookie })).json() as { inbound: { secret: string } };
    main = { ...opts.account, cookie, workspaceId: me.current.id, webhookSecret: conn.inbound.secret };
  } else {
    main = await signup({ kind: opts.kind ?? "demo" });
  }

  return {
    ...main, url, dataDir, signup, login,
    api: (p, init = {}) => raw(p, { cookie: main.cookie, ...init }),
    stop: () => new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      try { process.kill(-child.pid!, "SIGTERM"); } catch { child.kill("SIGTERM"); }
      setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* ya terminó */ } }, 5000);
    }),
  };
}
