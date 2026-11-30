// Envío de emails de la plataforma (verificación, recuperar contraseña, invitaciones, avisos de facturación).
// Proveedores (EMAIL_PROVIDER):
//   resend → API de Resend (RESEND_API_KEY)
//   smtp   → cualquier servidor SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_SECURE)
//   log    → no envía: guarda cada email en DATA_DIR/outbox.jsonl (desarrollo y pruebas). Es el valor por defecto.
// Remitente: EMAIL_FROM ("Marca <no-reply@tu-dominio.com>").
import { promises as fs } from "node:fs";
import path from "node:path";

import { dataDir } from "@/db/adapters";

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Tipo de email (para registros y pruebas). */
  tag: string;
}

export type EmailProvider = "resend" | "smtp" | "log";

export function emailProvider(): EmailProvider {
  const p = (process.env.EMAIL_PROVIDER ?? "log").toLowerCase();
  return p === "resend" || p === "smtp" ? p : "log";
}

const from = () => process.env.EMAIL_FROM ?? `${process.env.NEXT_PUBLIC_BRAND_NAME ?? "Atlas IA"} <no-reply@localhost>`;

/** Una línea de cabecera nunca puede llevar saltos de línea (evita inyección de cabeceras). */
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

let smtpTransport: Promise<import("nodemailer").Transporter> | null = null;

async function sendSmtp(m: Mail) {
  smtpTransport ??= import("nodemailer").then((nm) => nm.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "1" || Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? "" } : undefined,
    disableFileAccess: true, disableUrlAccess: true,
  }));
  const t = await smtpTransport;
  await t.sendMail({ from: from(), to: clean(m.to), subject: clean(m.subject), html: m.html, text: m.text, headers: { "X-Email-Tag": m.tag } });
}

async function sendResend(m: Mail) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("Falta RESEND_API_KEY");
  const res = await fetch(`${(process.env.RESEND_API_URL ?? "https://api.resend.com").replace(/\/$/, "")}/emails`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: from(), to: [clean(m.to)], subject: clean(m.subject), html: m.html, text: m.text, tags: [{ name: "tipo", value: m.tag.replace(/[^a-zA-Z0-9_-]/g, "_") }] }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function sendLog(m: Mail) {
  const file = path.join(dataDir(), "outbox.jsonl");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, JSON.stringify({ at: new Date().toISOString(), from: from(), ...m }) + "\n", { mode: 0o600 });
  if (process.env.NODE_ENV !== "test") console.info(`[email:${m.tag}] → ${m.to}: ${m.subject} (no enviado: EMAIL_PROVIDER=log)`);
}

/** Envía un email. Nunca lanza: devuelve si se envió (un fallo de email no debe romper el alta ni la facturación). */
export async function sendMail(m: Mail): Promise<boolean> {
  try {
    const p = emailProvider();
    if (p === "resend") await sendResend(m);
    else if (p === "smtp") await sendSmtp(m);
    else await sendLog(m);
    return true;
  } catch (e) {
    console.error(`[email:${m.tag}] no se pudo enviar a ${m.to}:`, (e as Error).message);
    return false;
  }
}

/** Solo pruebas/desarrollo: emails guardados por el proveedor "log". */
export async function readOutbox(): Promise<(Mail & { at: string })[]> {
  try {
    const t = await fs.readFile(path.join(dataDir(), "outbox.jsonl"), "utf8");
    return t.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Mail & { at: string });
  } catch { return []; }
}
