"use client";

import { useState } from "react";

import type { Me } from "@/platform/server";

import { Button, inputCls } from "../ui";

import { postJson } from "./PlatformBar";

const STEPS = ["Tu empresa", "Canales", "Reglas", "Listo"];

/** Asistente de alta de una empresa real: perfil → canales esenciales (con prueba) → reglas → oficina. */
export function Onboarding({ me }: { me: Me }) {
  const w = me.current;
  const [step, setStep] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // paso 0 sin espacio
  const [wsName, setWsName] = useState("");
  // perfil
  const [sector, setSector] = useState(w?.profile.sector ?? "");
  const [website, setWebsite] = useState(w?.profile.website ?? "");
  const [sources, setSources] = useState((w?.profile.leadSources ?? []).join(", "));
  // canales
  const [urls, setUrls] = useState({ leadsWebhookUrl: "", emailWebhookUrl: "", calendarWebhookUrl: "" });
  const [tests, setTests] = useState<Record<string, string>>({});
  // reglas
  const maxSends = w?.planInfo.maxDailySends ?? 100;
  const [cap, setCap] = useState(Math.min(50, maxSends));
  const [risk, setRisk] = useState<"none" | "low" | "medium">("low");
  const [autopilot, setAutopilot] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (!w) {
    return (
      <Shell step={-1}>
        <h1 className="text-xl font-semibold">Crea tu primer espacio</h1>
        <p className="mt-1 text-sm text-muted">Un espacio por empresa. Tus datos y conexiones quedan separados de los de cualquier otra.</p>
        <label className="mt-4 block space-y-1 text-sm"><span>Nombre de la empresa</span><input className={inputCls} value={wsName} onChange={(e) => setWsName(e.target.value)} /></label>
        {err && <p className="mt-2 text-sm text-paused" role="alert">{err}</p>}
        <div className="mt-4 flex gap-2">
          <Button variant="primary" disabled={busy || wsName.trim().length < 2} onClick={() => void run(async () => { await postJson("/api/workspaces", "POST", { name: wsName, kind: "live" }); location.reload(); })}>Crear empresa real</Button>
          <Button disabled={busy} onClick={() => void run(async () => { await postJson("/api/workspaces", "POST", { name: wsName || "Demo", kind: "demo" }); location.href = "/app"; })}>Crear demostración</Button>
        </div>
      </Shell>
    );
  }

  const test = async (connector: string) => {
    setTests((t) => ({ ...t, [connector]: "Probando…" }));
    const r = await postJson<{ ok: boolean; error?: string }>("/api/workspace/connections/test", "POST", { connector }).catch((e) => ({ ok: false, error: (e as Error).message }));
    setTests((t) => ({ ...t, [connector]: r.ok ? "✓ Responde" : `✕ ${r.error ?? "sin respuesta"}` }));
  };

  return (
    <Shell step={step}>
      {step === 0 && (
        <>
          <h1 className="text-xl font-semibold">Bienvenido, {me.user.name.split(" ")[0]}</h1>
          <p className="mt-1 text-sm text-muted">Tres pasos y tu equipo de agentes empieza a trabajar para <b>{w.name}</b> con datos reales.</p>
          <div className="mt-4 grid gap-3">
            <label className="space-y-1 text-sm"><span>¿A qué sector vendes?</span><input className={inputCls} value={sector} onChange={(e) => setSector(e.target.value)} placeholder="Clínicas dentales, despachos, inmobiliarias…" /></label>
            <label className="space-y-1 text-sm"><span>Tu web</span><input className={inputCls} value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" /></label>
            <label className="space-y-1 text-sm"><span>Fuentes de leads (opcional, separadas por comas)</span><input className={inputCls} value={sources} onChange={(e) => setSources(e.target.value)} placeholder="google-places, formulario-web" /></label>
          </div>
          <Nav busy={busy} err={err} onNext={() => void run(async () => {
            await postJson("/api/workspace", "PATCH", { profile: { sector, website, leadSources: sources.split(",").map((s) => s.trim()).filter(Boolean) } });
            setStep(1);
          })} />
        </>
      )}
      {step === 1 && (
        <>
          <h1 className="text-xl font-semibold">Conecta tus canales</h1>
          <p className="mt-1 text-sm text-muted">Con estos tres, el embudo completo funciona: entran leads, se les escribe y se agenda la reunión. Cada uno es un webhook de n8n, Make o tu propio servicio. Puedes completarlos más tarde en Ajustes → Conexiones; lo que no conectes queda en espera (nunca se simula).</p>
          <div className="mt-4 space-y-3">
            {([["leadsWebhookUrl", "leads", "Fuentes de leads", "Recibe {source, max} y devuelve {leads:[…]}"],
              ["emailWebhookUrl", "email", "Envío de email", "Recibe {to, subject, body, leadId}"],
              ["calendarWebhookUrl", "calendar", "Calendario", "Recibe el lead y responde {booked, slot}"]] as const).map(([k, id, label, help]) => (
              <div key={k} className="rounded-xl border border-line bg-panel-2 p-3">
                <div className="flex justify-between text-sm"><span className="font-medium">{label}</span><span className="text-xs text-muted">{tests[id]}</span></div>
                <p className="text-xs text-muted">{help}</p>
                <div className="mt-2 flex gap-2">
                  <input aria-label={label} className={inputCls} value={urls[k]} onChange={(e) => setUrls((u) => ({ ...u, [k]: e.target.value }))} placeholder="https://…" />
                  <Button disabled={!urls[k]} onClick={() => void run(async () => { await postJson("/api/workspace/connections", "PUT", { [k]: urls[k] }); await test(id); })}>Guardar y probar</Button>
                </div>
              </div>
            ))}
          </div>
          <Nav busy={busy} err={err} onBack={() => setStep(0)} nextLabel={Object.values(urls).some(Boolean) ? "Siguiente" : "Lo haré después"} onNext={() => void run(async () => {
            const filled = Object.fromEntries(Object.entries(urls).filter(([, v]) => v));
            if (Object.keys(filled).length) await postJson("/api/workspace/connections", "PUT", filled);
            setStep(2);
          })} />
        </>
      )}
      {step === 2 && (
        <>
          <h1 className="text-xl font-semibold">Tus reglas</h1>
          <p className="mt-1 text-sm text-muted">Puedes cambiarlas cuando quieras desde ⚙ Autonomía.</p>
          <div className="mt-4 grid gap-4">
            <label className="space-y-1 text-sm"><span>Envíos máximos al día: <b>{cap}</b> (tu plan permite {maxSends})</span>
              <input type="range" min={10} max={maxSends} step={10} value={cap} onChange={(e) => setCap(Number(e.target.value))} className="w-full" />
              <span className="block text-xs text-muted">Empieza bajo si el dominio es nuevo: la entregabilidad se cuida subiendo poco a poco.</span></label>
            <label className="space-y-1 text-sm"><span>Qué puede decidir el sistema sin ti</span>
              <select className={inputCls} value={risk} onChange={(e) => setRisk(e.target.value as typeof risk)}>
                <option value="none">Nada: todo pasa por mí</option><option value="low">Solo lo de riesgo bajo (recomendado)</option><option value="medium">Hasta riesgo medio</option>
              </select></label>
            <label className="flex items-start gap-2 rounded-xl border border-line bg-panel-2 p-3 text-sm">
              <input type="checkbox" className="mt-1" checked={autopilot} onChange={(e) => setAutopilot(e.target.checked)} />
              <span><b>Activar el piloto automático al terminar</b><br /><span className="text-xs text-muted">Los agentes trabajan solos 24/7 dentro de estas reglas. Lo arriesgado siempre espera tu decisión.</span></span>
            </label>
          </div>
          <Nav busy={busy} err={err} onBack={() => setStep(1)} onNext={() => void run(async () => {
            await postJson("/api/policy", "PATCH", { dailySendCap: cap, autoResolveMaxRisk: risk });
            setStep(3);
          })} />
        </>
      )}
      {step === 3 && (
        <>
          <h1 className="text-xl font-semibold">Todo listo</h1>
          <p className="mt-1 text-sm text-muted">Tu oficina está preparada. Los agentes con su canal conectado empiezan a trabajar; el resto te dirá qué conexión necesita.</p>
          <ul className="mt-4 space-y-1 text-sm">
            <li>✓ Habla con Jarvis por voz desde «Jarvis»</li>
            <li>✓ Las decisiones importantes llegan a tu bandeja</li>
            <li>✓ Invita a tu equipo desde Ajustes → Equipo</li>
          </ul>
          {err && <p className="mt-2 text-sm text-paused" role="alert">{err}</p>}
          <div className="mt-6">
            <Button variant="primary" disabled={busy} onClick={() => void run(async () => {
              await postJson("/api/workspace", "PATCH", { onboardingDone: true });
              if (autopilot) await postJson("/api/engine", "POST", { action: "start" });
              location.href = "/app";
            })}>Ir a mi oficina</Button>
          </div>
        </>
      )}
    </Shell>
  );
}

function Shell({ step, children }: { step: number; children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {step >= 0 && (
        <ol className="mb-6 flex gap-2 text-xs" aria-label="Pasos">
          {STEPS.map((s, i) => <li key={s} className={`flex-1 rounded-full border px-2 py-1 text-center ${i === step ? "border-accent text-accent" : i < step ? "border-working/50 text-working" : "border-line text-muted"}`} aria-current={i === step ? "step" : undefined}>{i + 1}. {s}</li>)}
        </ol>
      )}
      <div className="rounded-2xl border border-line bg-panel p-6">{children}</div>
    </main>
  );
}

function Nav({ onBack, onNext, busy, err, nextLabel = "Siguiente" }: { onBack?: () => void; onNext: () => void; busy: boolean; err: string | null; nextLabel?: string }) {
  return (
    <>
      {err && <p className="mt-3 text-sm text-paused" role="alert">{err}</p>}
      <div className="mt-6 flex justify-between">
        {onBack ? <Button onClick={onBack}>Atrás</Button> : <span />}
        <Button variant="primary" disabled={busy} onClick={onNext}>{busy ? "Guardando…" : nextLabel}</Button>
      </div>
    </>
  );
}
