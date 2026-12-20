// Plantillas de los emails de la plataforma (HTML sencillo y compatible + versión de texto).
import type { Mail } from "./email";

const brand = () => process.env.NEXT_PUBLIC_BRAND_NAME ?? "Atlas IA";
const support = () => process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "soporte@tu-dominio.com";
const legal = () => process.env.NEXT_PUBLIC_LEGAL_NAME ?? "Tu Empresa S.L.";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function layout(title: string, paragraphs: string[], cta?: { label: string; url: string }, footnote?: string): { html: string; text: string } {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.55">${esc(p)}</p>`).join("");
  const button = cta
    ? `<p style="margin:22px 0"><a href="${esc(cta.url)}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;display:inline-block">${esc(cta.label)}</a></p>
       <p style="font-size:12px;color:#64748b;word-break:break-all">Si el botón no funciona, copia este enlace: ${esc(cta.url)}</p>` : "";
  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
  <div style="max-width:560px;margin:0 auto;padding:28px 16px">
    <div style="font-weight:700;font-size:18px;margin-bottom:16px">◆ ${esc(brand())}</div>
    <div style="background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:26px">
      <h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>${body}${button}
      ${footnote ? `<p style="font-size:12px;color:#64748b;margin-top:18px">${esc(footnote)}</p>` : ""}
    </div>
    <p style="font-size:12px;color:#64748b;margin-top:16px">${esc(legal())} · ${esc(support())}</p>
  </div></body></html>`;
  const text = [title, "", ...paragraphs, ...(cta ? ["", `${cta.label}: ${cta.url}`] : []), ...(footnote ? ["", footnote] : []), "", `${legal()} · ${support()}`].join("\n");
  return { html, text };
}

const mail = (to: string, tag: string, subject: string, c: { html: string; text: string }): Mail => ({ to, tag, subject, ...c });
const first = (name: string) => name.split(" ")[0] || name;

export const templates = {
  verify: (to: string, name: string, url: string) => mail(to, "verify", `Confirma tu email · ${brand()}`, layout(`Hola, ${first(name)}`, [
    `Gracias por crear tu cuenta en ${brand()}. Confirma tu email para activar la facturación y recibir los avisos importantes de tu cuenta.`,
  ], { label: "Confirmar mi email", url }, "El enlace caduca en 48 horas. Si no creaste esta cuenta, ignora este mensaje.")),

  reset: (to: string, name: string, url: string) => mail(to, "reset", `Restablece tu contraseña · ${brand()}`, layout(`Hola, ${first(name)}`, [
    "Hemos recibido una solicitud para restablecer tu contraseña. Al cambiarla se cerrarán todas tus sesiones abiertas.",
  ], { label: "Elegir una contraseña nueva", url }, "El enlace caduca en 1 hora y solo se puede usar una vez. Si no lo pediste tú, ignora este mensaje: tu contraseña no cambia.")),

  invite: (to: string, inviter: string, workspace: string, role: string, url: string) => mail(to, "invite", `${inviter} te invita a ${workspace}`, layout("Te han invitado a un equipo", [
    `${inviter} te ha invitado a unirte a «${workspace}» en ${brand()} con el rol de ${role}.`,
  ], { label: "Aceptar la invitación", url }, "La invitación caduca en 7 días y es personal: no la reenvíes.")),

  passwordChanged: (to: string, name: string) => mail(to, "password_changed", `Tu contraseña ha cambiado · ${brand()}`, layout(`Hola, ${first(name)}`, [
    "Te confirmamos que la contraseña de tu cuenta se acaba de cambiar y que se han cerrado tus otras sesiones.",
    `Si no has sido tú, escríbenos ya a ${support()}.`,
  ])),

  trialEnding: (to: string, workspace: string, days: number, url: string) => mail(to, "trial_ending", `Tu prueba de ${workspace} termina en ${days} día${days === 1 ? "" : "s"}`, layout("Tu prueba está a punto de terminar", [
    `La prueba gratuita de «${workspace}» termina en ${days} día${days === 1 ? "" : "s"}. Elige un plan para que tu equipo de agentes siga trabajando sin interrupciones.`,
  ], { label: "Elegir plan", url })),

  trialEnded: (to: string, workspace: string, url: string) => mail(to, "trial_ended", `La prueba de ${workspace} ha terminado`, layout("Tu prueba ha terminado", [
    `Los agentes de «${workspace}» se han detenido. Tus datos siguen guardados: elige un plan y todo vuelve a funcionar al momento.`,
  ], { label: "Reactivar mi cuenta", url })),

  weeklyReport: (to: string, workspace: string, r: { week: number; text: string; newClients: number; cash: number; mrr: number; meetings: number; costPerMeetingEur: number | null }, url: string) =>
    mail(to, "weekly_report", `Informe semanal de ${workspace}: ${r.meetings} reuniones, ${r.newClients} clientes nuevos`, layout(`Semana ${r.week} en «${workspace}»`, [
      `Reuniones: ${r.meetings} · Clientes nuevos: ${r.newClients} · Cobrado: ${Math.round(r.cash).toLocaleString("es-ES")} € · MRR: ${Math.round(r.mrr).toLocaleString("es-ES")} €` +
        (r.costPerMeetingEur !== null ? ` · Coste por reunión: ${r.costPerMeetingEur.toLocaleString("es-ES", { maximumFractionDigits: 2 })} €` : ""),
      r.text,
    ], { label: "Abrir mi oficina", url }, "Recibes este informe por ser propietario del espacio. Puedes desactivarlo en Ajustes → Empresa.")),

  handoffReady: (to: string, workspace: string, h: { company: string; sector: string; city: string; contact: string; phone: string | null; email: string | null;
    replyText: string | null; brief: { summary: string; whyNow: string; proposal: string; callScript: string[]; likelyObjections: { q: string; a: string }[]; bestTime: string | null } }, url: string) =>
    mail(to, "handoff_ready", `🔥 Interesado listo: ${h.company} (${h.city})`, layout(`Llama a ${h.company}`, [
      `${h.company} · ${h.sector} · ${h.city}`,
      `Contacto: ${h.contact || "—"} · Teléfono: ${h.phone ?? "—"} · Email: ${h.email ?? "—"}${h.brief.bestTime ? ` · Mejor momento: ${h.brief.bestTime}` : ""}`,
      h.brief.summary,
      ...(h.replyText ? [`Lo que respondió: «${h.replyText.slice(0, 600)}»`] : []),
      `Por qué ahora: ${h.brief.whyNow}`,
      `Qué proponerle: ${h.brief.proposal}`,
      `Guion: ${h.brief.callScript.map((x, i) => `${i + 1}) ${x}`).join(" ")}`,
      ...h.brief.likelyObjections.slice(0, 3).map((o) => `Si dice «${o.q}»: ${o.a}`),
    ], { label: "Abrir la ficha", url }, `Espacio: ${workspace}. Marca en la ficha si le has llamado o has agendado la visita.`)),

  paymentFailed: (to: string, workspace: string, url: string) => mail(to, "payment_failed", `No hemos podido cobrar la suscripción de ${workspace}`, layout("Problema con el pago", [
    `No hemos podido cobrar la suscripción de «${workspace}». Actualiza el método de pago para evitar que el servicio se interrumpa.`,
  ], { label: "Actualizar el pago", url })),
};
