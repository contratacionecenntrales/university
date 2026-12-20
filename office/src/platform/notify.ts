// Envío de los emails de la plataforma con los enlaces correctos (URL pública configurada o la de la petición).
import { sendMail } from "./email";
import { templates } from "./email-templates";
import type { Platform } from "./service";
import { ROLE_LABEL, type Role } from "./types";

/**
 * URL pública de la plataforma para enlaces (emails, webhooks, Stripe). En producción define PUBLIC_URL;
 * si no, se usa el host real de la petición (cabeceras Host / X-Forwarded-*).
 */
export function publicOrigin(req?: Request): string {
  const env = process.env.PUBLIC_URL?.replace(/\/$/, "");
  if (env) return env;
  if (!req) return "http://localhost:3000";
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]!.trim();
  const proto = (req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "")).split(",")[0]!.trim();
  return /^[a-z0-9.\-]+(:\d+)?$|^\[[0-9a-f:]+\](:\d+)?$/i.test(host) ? `${proto === "https" ? "https" : "http"}://${host}` : new URL(req.url).origin;
}

/**
 * URL para los enlaces de los EMAILS. En producción solo vale PUBLIC_URL: construirla con la cabecera Host
 * permitiría que alguien pidiera una recuperación de contraseña con un host falso y el enlace apuntara a su dominio.
 */
export function emailOrigin(req?: Request): string {
  const env = process.env.PUBLIC_URL?.replace(/\/$/, "");
  if (env) return env;
  if (process.env.NODE_ENV === "production") throw new Error("Define PUBLIC_URL para enviar emails con enlaces");
  return publicOrigin(req);
}

export const notify = {
  verify: (to: string, name: string, token: string, origin: string) => sendMail(templates.verify(to, name, `${origin}/verify-email/${token}`)),
  reset: (to: string, name: string, token: string, origin: string) => sendMail(templates.reset(to, name, `${origin}/reset-password/${token}`)),
  invite: (to: string, inviter: string, workspace: string, role: Role, url: string) => sendMail(templates.invite(to, inviter, workspace, ROLE_LABEL[role].toLowerCase(), url)),
  passwordChanged: (to: string, name: string) => sendMail(templates.passwordChanged(to, name)),
  async paymentFailed(p: Platform, workspaceId: string, origin: string) {
    const ws = await p.store.read((d) => d.workspaces.find((w) => w.id === workspaceId) ?? null);
    if (!ws) return 0;
    const to = await p.billingContacts(workspaceId);
    for (const t of to) await sendMail(templates.paymentFailed(t, ws.name, `${origin}/app/settings?tab=billing`));
    await p.markNotice(workspaceId, "paymentFailedAt");
    return to.length;
  },
};

/** Avisos programados (se ejecuta cada hora): fin de prueba próximo y prueba terminada. */
export async function runBillingNotices(p: Platform, origin?: string, now = new Date()): Promise<number> {
  try { origin ??= emailOrigin(); } catch (e) { console.error("[email]", (e as Error).message); return 0; }
  const due = await p.dueNotices(now);
  let sent = 0;
  for (const n of due) {
    const url = `${origin}/app/settings?tab=billing`;
    for (const to of n.to) {
      const ok = await sendMail(n.kind === "trial_ending" ? templates.trialEnding(to, n.workspace, n.days, url) : templates.trialEnded(to, n.workspace, url));
      if (ok) sent += 1;
    }
  }
  return sent;
}

/**
 * Informe semanal por email a los propietarios (se comprueba cada hora): cuando un espacio REAL genera un informe
 * nuevo, se envía una vez. Se puede desactivar por espacio (Ajustes → Empresa).
 */
export async function runReportEmails(p: Platform, registry: { usageOf(id: string): Promise<unknown>; reportOf(id: string): Promise<ReportForEmail | null> }, origin?: string): Promise<number> {
  try { origin ??= emailOrigin(); } catch (e) { console.error("[email]", (e as Error).message); return 0; }
  const list = await p.store.read((d) => d.workspaces.filter((w) => w.kind === "live" && !w.suspended && w.profile.weeklyEmail !== false));
  let sent = 0;
  for (const w of list) {
    const r = await registry.reportOf(w.id);
    if (!r || !(await p.claimReport(w.id, r.id))) continue;
    for (const to of await p.billingContacts(w.id)) {
      if (await sendMail(templates.weeklyReport(to, w.name, r, `${origin}/app`))) sent += 1;
    }
  }
  return sent;
}

export interface ReportForEmail { id: string; week: number; text: string; newClients: number; cash: number; mrr: number; meetings: number; costPerMeetingEur: number | null }

/**
 * Aviso inmediato (cada 5 minutos) por cada interesado listo nuevo: email a los propietarios con la ficha de visita.
 * Se envía una sola vez por interesado y funciona también en espacios de demostración solo si se pide (no por defecto).
 */
export async function runHandoffEmails(p: Platform, registry: { pendingHandoffs(id: string): Promise<HandoffMail[]>; markHandoffNotified(id: string, leadIds: string[]): Promise<void> }, origin?: string): Promise<number> {
  try { origin ??= emailOrigin(); } catch (e) { console.error("[email]", (e as Error).message); return 0; }
  const list = await p.store.read((d) => d.workspaces.filter((w) => w.kind === "live" && !w.suspended));
  let sent = 0;
  for (const w of list) {
    const pending = await registry.pendingHandoffs(w.id);
    if (!pending.length) continue;
    const to = await p.billingContacts(w.id);
    for (const h of pending) {
      for (const t of to) if (await sendMail(templates.handoffReady(t, w.name, h, `${origin}/app?interesados=${encodeURIComponent(h.leadId)}`))) sent += 1;
    }
    await registry.markHandoffNotified(w.id, pending.map((h) => h.leadId));
  }
  return sent;
}

export interface HandoffMail {
  leadId: string; company: string; sector: string; city: string; contact: string; phone: string | null; email: string | null; replyText: string | null;
  brief: { summary: string; whyNow: string; proposal: string; callScript: string[]; likelyObjections: { q: string; a: string }[]; bestTime: string | null };
}
