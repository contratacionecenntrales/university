"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { lostPerMonth } from "@/campaigns/calc";

const eur = (n: number) => n.toLocaleString("es-ES", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

/** Calculadora de llamadas perdidas: el «lead magnet» que da una cifra concreta antes de pedir datos. */
export function LostCallsCalculator(props: { callsPerDay: number; valueEur: number; noun: string; onChange?: (lost: number) => void }) {
  const [calls, setCalls] = useState(props.callsPerDay);
  const [missed, setMissed] = useState(25);
  const [conv, setConv] = useState(20);
  const [value, setValue] = useState(props.valueEur);
  const lost = useMemo(() => lostPerMonth({ callsPerDay: calls, missedPct: missed, convPct: conv, valueEur: value }), [calls, missed, conv, value]);
  const { onChange } = props;
  useEffect(() => { onChange?.(lost); }, [lost, onChange]);
  const field = (label: string, v: number, set: (n: number) => void, suffix: string, max: number) => (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <div className="mt-1 flex items-center gap-2">
        <input type="number" inputMode="numeric" min={0} max={max} value={v} onChange={(e) => set(Number(e.target.value))}
          className="w-28 rounded-lg border border-line bg-bg px-3 py-2" />
        <span className="text-muted">{suffix}</span>
      </div>
    </label>
  );
  return (
    <div className="rounded-2xl border border-line bg-panel p-5" data-testid="calculator">
      <h2 className="text-lg font-semibold">¿Cuánto pierdes por llamadas sin atender?</h2>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {field("Llamadas al día", calls, setCalls, "llamadas", 2000)}
        {field("Sin atender (en consulta, fuera de horario…)", missed, setMissed, "%", 100)}
        {field(`De esas, acabarían en ${props.noun}`, conv, setConv, "%", 100)}
        {field(`Valor de un ${props.noun}`, value, setValue, "€", 1_000_000)}
      </div>
      <p className="mt-5 text-sm text-muted">Al mes se te escapan unos</p>
      <p className="text-4xl font-bold text-accent" data-testid="lost">{eur(lost)}</p>
      <p className="mt-2 text-xs text-muted">Estimación con 22 días laborables. Cambia las cifras por las tuyas: la auditoría gratuita lo mide con tus datos reales.</p>
    </div>
  );
}

/** Formulario de auditoría gratuita con consentimiento expreso (base legal para contactar). */
export function AuditForm(props: {
  formKey: string | null; consentText: string; sector?: string; city?: string; page?: string; refCode?: string;
  calc?: { callsPerDay: number; valueEur: number; noun: string };
}) {
  const opened = useRef(Date.now());
  const lost = useRef<number | undefined>(undefined);
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!props.formKey) return;
    const fd = new FormData(e.currentTarget);
    const s = (k: string) => String(fd.get(k) ?? "").trim();
    setState("sending"); setErr("");
    try {
      const r = await fetch(`/api/public/${encodeURIComponent(props.formKey)}/audit`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          company: s("company"), contact: s("contact") || undefined, email: s("email"), phone: s("phone"),
          sector: props.sector, city: s("city") || props.city, message: s("message") || undefined, page: props.page,
          ref: props.refCode || undefined, lostEur: lost.current, consent: fd.get("consent") === "on",
          hp: s("hp"), elapsedMs: Date.now() - opened.current,
        }),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "No se pudo enviar");
      setState("done");
    } catch (x) { setErr((x as Error).message); setState("error"); }
  };

  return (
    <div className="space-y-6">
      {props.calc && <LostCallsCalculator {...props.calc} onChange={(n) => { lost.current = n; }} />}
      <div className="rounded-2xl border border-line bg-panel p-5" id="auditoria">
        <h2 className="text-lg font-semibold">Pide tu auditoría gratuita</h2>
        <p className="mt-1 text-sm text-muted">Te decimos en 15 minutos cuántas llamadas y mensajes estás perdiendo y cómo atenderlos todos. Sin compromiso.</p>
        {state === "done" ? (
          <p className="mt-4 rounded-lg bg-accent/10 p-4 text-sm" role="status" data-testid="audit-ok">¡Recibido! Te contactamos en menos de un día laborable.</p>
        ) : !props.formKey ? (
          <p className="mt-4 text-sm text-muted">El formulario no está activo todavía.</p>
        ) : (
          <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2">
            <input name="company" required minLength={2} placeholder="Empresa" aria-label="Empresa" className="rounded-lg border border-line bg-bg px-3 py-2" />
            <input name="contact" placeholder="Tu nombre" aria-label="Tu nombre" className="rounded-lg border border-line bg-bg px-3 py-2" />
            <input name="email" type="email" placeholder="Email" aria-label="Email" className="rounded-lg border border-line bg-bg px-3 py-2" />
            <input name="phone" type="tel" placeholder="Teléfono" aria-label="Teléfono" className="rounded-lg border border-line bg-bg px-3 py-2" />
            {!props.city && <input name="city" placeholder="Ciudad" aria-label="Ciudad" className="rounded-lg border border-line bg-bg px-3 py-2 sm:col-span-2" />}
            <textarea name="message" rows={3} placeholder="¿Qué te gustaría mejorar? (opcional)" aria-label="Mensaje" className="rounded-lg border border-line bg-bg px-3 py-2 sm:col-span-2" />
            {/* Campo trampa: invisible para personas */}
            <input name="hp" tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
            <label className="flex items-start gap-2 text-xs text-muted sm:col-span-2">
              <input type="checkbox" name="consent" required className="mt-0.5" />
              <span>{props.consentText} <a href="/legal/privacidad" className="underline">Privacidad</a>.</span>
            </label>
            {err && <p className="text-sm text-red-500 sm:col-span-2" role="alert">{err}</p>}
            <button disabled={state === "sending"} className="rounded-lg bg-accent px-4 py-2 font-semibold text-white disabled:opacity-60 sm:col-span-2">
              {state === "sending" ? "Enviando…" : "Quiero mi auditoría gratuita"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
