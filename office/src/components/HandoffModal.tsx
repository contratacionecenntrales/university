"use client";

import { useEffect, useState } from "react";

import type { HandoffItem, HandoffStatus } from "@/domain/types";
import { type CallAnalysis, type CallOutcome, MIN_CALLS, OBJECTIONS, TECHNIQUES } from "@/orchestrator/calls";
import { api, type LiveSnapshot } from "@/hooks/useOffice";

import { Button, Chip, inputCls, Modal, timeAgo } from "./ui";

const LABEL: Record<HandoffStatus, string> = { ready: "Por llamar", called: "Llamado", visit: "Visita agendada", won: "Ganado", later: "Más adelante", lost: "Descartado" };
const TONE: Record<HandoffStatus, string> = {
  ready: "border-needs/60 text-needs", called: "border-accent/60 text-accent", visit: "border-learning/60 text-learning",
  won: "border-working/60 text-working", later: "border-line text-muted", lost: "border-line text-muted",
};

/** Bandeja de interesados listos: la persona llama, visita y cierra; los agentes ya no les escriben. */
export function HandoffModal({ open, onClose, snap, focus }: { open: boolean; onClose: () => void; snap: LiveSnapshot; focus?: string | null }) {
  const [filter, setFilter] = useState<"open" | "all">("open");
  const items = snap.handoff.filter((h) => filter === "all" || h.status === "ready" || h.status === "called" || h.status === "visit");
  const pending = snap.handoff.filter((h) => h.status === "ready").length;
  return (
    <Modal open={open} onClose={onClose} title={`🔥 Interesados listos para llamar${pending ? ` · ${pending} por llamar` : ""}`} wide>
      {!snap.campaign && !snap.handoff.length ? (
        <div className="space-y-2 text-sm">
          <p>Aún no hay campaña activa. En <b>Ajustes → Empresa → Campaña</b> aplica «Oficinas virtuales con IA · Asturias»: los agentes buscarán empresas, les escribirán y solo te pasarán aquí a quien de verdad quiera hablar contigo.</p>
          <a className="font-semibold text-accent underline" href="/app/settings?tab=company">Ir a la campaña</a>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {snap.campaign && <Chip className="text-muted">{snap.campaign.name}</Chip>}
            <span className="text-muted">{snap.handoff.length} entregados · {snap.handoff.filter((h) => h.status === "visit").length} visitas · {snap.handoff.filter((h) => h.status === "won").length} ganados</span>
            <span className="ml-auto flex gap-1">
              <Button variant={filter === "open" ? "primary" : "default"} onClick={() => setFilter("open")}>Abiertos</Button>
              <Button variant={filter === "all" ? "primary" : "default"} onClick={() => setFilter("all")}>Todos</Button>
            </span>
          </div>
          <CallInsights snap={snap} />
          {!items.length && <p className="text-sm text-muted">No hay interesados en esta vista. Te avisaremos (aquí, en Jarvis y por email) en cuanto entre el siguiente.</p>}
          <ul className="space-y-3" data-testid="handoff-list">
            {items.map((h) => <HandoffCard key={h.leadId} h={h} initiallyOpen={focus === h.leadId || items.length === 1} />)}
          </ul>
        </div>
      )}
    </Modal>
  );
}

function HandoffCard({ h, initiallyOpen }: { h: HandoffItem; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [note, setNote] = useState("");
  const [visitAt, setVisitAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (patch: { status?: HandoffStatus; note?: string; visitAt?: string | null }) => {
    setBusy(true); setErr(null);
    try { await api(`/api/handoff/${encodeURIComponent(h.leadId)}`, "PATCH", patch); setNote(""); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const b = h.brief;
  return (
    <li className="rounded-2xl border border-line bg-panel-2 p-4" data-handoff={h.leadId}>
      <button className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${TONE[h.status]}`}>{LABEL[h.status]}</span>
        <b className="text-base">{h.company}</b>
        <span className="text-sm text-muted">{h.sector} · {h.city}</span>
        <span className="ml-auto text-xs text-muted">{timeAgo(h.readyAt)}</span>
      </button>
      <p className="mt-2 text-sm">{b.summary}</p>
      <div className="mt-2 flex flex-wrap gap-3 text-sm">
        {h.phone ? <a className="font-semibold text-accent underline" href={`tel:${h.phone.replace(/\s/g, "")}`}>📞 {h.phone}</a> : <span className="text-muted">Sin teléfono: contesta a su email</span>}
        {h.email && <a className="text-accent underline" href={`mailto:${h.email}`}>✉ {h.email}</a>}
        {h.contact && <span>👤 {h.contact}</span>}
        {b.bestTime && <span>🕒 {b.bestTime}</span>}
        {h.visitAt && <span>📅 Visita: {new Date(h.visitAt).toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" })}</span>}
      </div>
      {open && (
        <div className="mt-3 space-y-3 text-sm">
          {h.replyText && <blockquote className="rounded-lg border-l-4 border-accent bg-panel p-3 italic">«{h.replyText.slice(0, 1200)}»</blockquote>}
          <dl className="grid gap-2 sm:grid-cols-2">
            <div><dt className="text-xs font-semibold uppercase text-muted">Por qué ahora</dt><dd>{b.whyNow}</dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Qué proponerle</dt><dd>{b.proposal}</dd></div>
            {b.hook && <div className="sm:col-span-2"><dt className="text-xs font-semibold uppercase text-muted">Gancho que funcionó</dt><dd>{b.hook}</dd></div>}
          </dl>
          <div>
            <p className="text-xs font-semibold uppercase text-muted">Guion de llamada</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">{b.callScript.map((s) => <li key={s}>{s}</li>)}</ol>
          </div>
          {b.likelyObjections.length > 0 && (
            <div>
              <p className="text-xs font-semibold uppercase text-muted">Objeciones probables</p>
              <ul className="mt-1 space-y-1">{b.likelyObjections.map((o) => <li key={o.q}><b>«{o.q}»</b> → {o.a}</li>)}</ul>
            </div>
          )}
          {h.notes.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-line bg-panel p-2 text-xs">{h.notes.map((n) => <li key={n.at}><span className="text-muted">{timeAgo(n.at)} · {n.by}:</span> {n.text}</li>)}</ul>
          )}
          <div className="space-y-2 rounded-xl border border-line bg-panel p-3">
            <textarea aria-label={`Nota sobre ${h.company}`} className={`${inputCls} h-16`} placeholder="Nota (qué te dijo, próximos pasos…)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={busy} onClick={() => void act({ status: "called", note })}>Llamado</Button>
              <input aria-label="Fecha de la visita" type="datetime-local" className="rounded-lg border border-line bg-panel-2 px-2 py-1 text-sm" value={visitAt} onChange={(e) => setVisitAt(e.target.value)} />
              <Button variant="primary" disabled={busy || !visitAt} onClick={() => void act({ status: "visit", visitAt: new Date(visitAt).toISOString(), note })}>Visita agendada</Button>
              <Button disabled={busy} onClick={() => void act({ status: "won", note })}>Ganado</Button>
              <Button disabled={busy} onClick={() => void act({ status: "later", note })} title="Vuelve a la nutrición: se le escribirá más adelante">Más adelante</Button>
              <Button variant="danger" disabled={busy} onClick={() => void act({ status: "lost", note })}>Descartar</Button>
              {note && <Button disabled={busy} onClick={() => void act({ note })}>Guardar nota</Button>}
            </div>
            {err && <p className="text-xs text-paused" role="alert">{err}</p>}
          </div>
          <CallBox h={h} />
          {h.status === "won" && h.referralCode && <ReferralLink code={h.referralCode} company={h.company} />}
        </div>
      )}
    </li>
  );
}

/** Qué técnicas preceden a un «sí» en tus llamadas, por sector (con al menos MIN_CALLS llamadas). */
function CallInsights({ snap }: { snap: LiveSnapshot }) {
  const rows = snap.callInsights.filter((s) => s.calls >= MIN_CALLS).slice(0, 4);
  if (!rows.length) return null;
  return (
    <div className="rounded-xl border border-accent/30 bg-accent/5 p-3 text-xs" data-testid="call-insights">
      <p className="mb-1 text-[11px] font-semibold uppercase text-muted">Lo que precede a un «sí» en tus llamadas</p>
      {rows.map((s) => (
        <p key={s.sector}><b>{s.sector}</b> ({s.calls} llamadas, {Math.round(s.positiveRate * 100)} % positivas): {s.techniques.filter((t) => t.uses >= 3).slice(0, 3).map((t) => `${t.label} ×${t.lift.toFixed(1)}`).join(" · ") || "aún sin patrón claro"}
          {s.objections[0] && <span className="text-muted"> · objeción nº 1: {s.objections[0].label}</span>}</p>
      ))}
    </div>
  );
}

const OUTCOMES: { id: CallOutcome; label: string }[] = [
  { id: "visit", label: "Visita" }, { id: "won", label: "Ganado" }, { id: "interested", label: "Interesado" },
  { id: "later", label: "Más adelante" }, { id: "no", label: "No" }, { id: "no_answer", label: "No contesta" },
];
const TECH_LABEL: Record<string, string> = Object.fromEntries(TECHNIQUES.map((t) => [t.id, t.label]));
const OBJ_LABEL: Record<string, string> = Object.fromEntries(OBJECTIONS.map((o) => [o.id, o.label]));

/** Registrar una llamada (transcripción o notas): se analiza y alimenta el guion del sector. */
function CallBox({ h }: { h: HandoffItem }) {
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<CallOutcome>("visit");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [last, setLast] = useState<CallAnalysis | null>(null);
  const send = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ analysis: CallAnalysis }>(`/api/handoff/${encodeURIComponent(h.leadId)}/call`, "POST", { outcome, transcript: text }); setLast(r.analysis); setText(""); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded-xl border border-accent/30 bg-panel p-3" data-testid="call-box">
      <p className="text-xs font-semibold uppercase text-muted">📞 Registrar llamada · aprende qué frases llevan al «sí»</p>
      <textarea aria-label={`Transcripción de la llamada con ${h.company}`} className={`${inputCls} h-24`} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={"Pega la transcripción o tus notas. Mejor con hablantes:\nYo: ¿Cuántas llamadas pierdes a la semana?\nCliente: Unas diez…"} />
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Resultado de la llamada" className="rounded-lg border border-line bg-panel-2 px-2 py-1 text-sm" value={outcome} onChange={(e) => setOutcome(e.target.value as CallOutcome)}>
          {OUTCOMES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
        <Button variant="primary" disabled={busy || !text.trim()} onClick={() => void send()}>Analizar y guardar</Button>
        {err && <span className="text-xs text-paused" role="alert">{err}</span>}
      </div>
      {last && (
        <p className="text-xs" data-testid="call-analysis">
          {last.techniques.length ? <>Técnicas: <b>{last.techniques.map((t) => TECH_LABEL[t]).join(" · ")}</b>. </> : "Sin técnicas reconocidas. "}
          {last.objections.length > 0 && <>Objeciones: {last.objections.map((o) => OBJ_LABEL[o]).join(" · ")}. </>}
          {last.talkRatioPct !== null && <>Hablaste el {last.talkRatioPct} %. </>}
          {last.nextStep && <>Siguiente paso: «{last.nextStep}».</>}
        </p>
      )}
      {h.calls.length > 0 && (
        <ul className="space-y-0.5 text-xs text-muted">{h.calls.map((c) => <li key={c.at}>{timeAgo(c.at)} · {OUTCOMES.find((o) => o.id === c.outcome)?.label}{c.techniques.length ? ` · ${c.techniques.map((t) => TECH_LABEL[t]).join(", ")}` : ""}</li>)}</ul>
      )}
    </div>
  );
}

let formPathCache: Promise<string | null> | null = null;
/** Enlace de recomendación de un cliente ganado: quien entra por él llega como referido (con relación previa). */
function ReferralLink({ code, company }: { code: string; company: string }) {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    formPathCache ??= fetch("/api/workspace/inbound", { cache: "no-store" }).then((r) => r.json()).then((x: { formPath?: string }) => x.formPath ?? null).catch(() => null);
    void formPathCache.then(setPath);
  }, []);
  if (!path) return null;
  const url = `${window.location.origin}${path}?ref=${code}`;
  const text = `Hola, soy cliente de esta empresa y me ayudan con las llamadas y las citas. Si te interesa, pide aquí tu auditoría gratuita: ${url}`;
  return (
    <div className="rounded-xl border border-working/40 bg-working/10 p-3 text-sm" data-testid="referral-link">
      <p className="font-semibold">Pide a {company} que te recomiende</p>
      <p className="mt-1 break-all"><a className="text-accent underline" href={url} target="_blank" rel="noreferrer">{url}</a></p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button onClick={() => void navigator.clipboard?.writeText(url)}>Copiar enlace</Button>
        <a className="rounded-lg border border-line px-3 py-1 text-sm hover:border-accent" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Mensaje para WhatsApp</a>
      </div>
    </div>
  );
}
