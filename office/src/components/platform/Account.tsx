"use client";

import { useCallback, useEffect, useState } from "react";

import type { Me } from "@/platform/server";

import { Button, inputCls } from "../ui";

import { postJson } from "./PlatformBar";

interface SessionRow { id: string; createdAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null; current: boolean }

function Card({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="mb-5 rounded-2xl border border-line bg-panel p-5">
      <h2 className="font-semibold">{title}</h2>
      {desc && <p className="mt-1 text-sm text-muted">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

const device = (ua: string | null) => {
  if (!ua) return "Dispositivo desconocido";
  const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Mac OS/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Otro";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  return `${br} · ${os}`;
};

/** Mi cuenta: contraseña, verificación en dos pasos y sesiones abiertas (disponible para cualquier rol). */
export function Account({ me }: { me: Me }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const say = (ok: boolean, text: string) => setMsg({ ok, text });
  // contraseña
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  // 2FA
  const [mfaOn, setMfaOn] = useState(me.user.mfaEnabled);
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disablePw, setDisablePw] = useState("");
  // sesiones
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const load = useCallback(async () => setSessions(await (await fetch("/api/auth/sessions", { cache: "no-store" })).json()), []);
  useEffect(() => { void load(); }, [load]);

  const run = async (fn: () => Promise<void>) => { setMsg(null); try { await fn(); } catch (e) { say(false, (e as Error).message); } };

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-semibold">Mi cuenta</h1>
      <p className="text-sm text-muted">{me.user.name} · {me.user.email}</p>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-3 rounded-lg border p-2 text-sm ${msg.ok ? "border-working/40 text-working" : "border-paused/40 text-paused"}`}>{msg.text}</p>}

      <div className="mt-6">
        <Card title="Verificación en dos pasos" desc="Además de la contraseña, al entrar se pide un código de tu app de autenticación (Google Authenticator, Microsoft Authenticator, 1Password...). Muy recomendable para propietarios y administradores.">
          {mfaOn && !codes && (
            <div className="space-y-3" data-testid="mfa-on">
              <p className="text-sm text-working">● Activada</p>
              <div className="flex flex-wrap gap-2">
                <input aria-label="Contraseña para desactivar" type="password" className={`${inputCls} max-w-[12rem]`} placeholder="Contraseña" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} />
                <input aria-label="Código para desactivar" className={`${inputCls} max-w-[10rem]`} placeholder="Código" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" />
                <Button variant="danger" onClick={() => void run(async () => { await postJson("/api/auth/2fa", "POST", { action: "disable", password: disablePw, code }); setMfaOn(false); setCode(""); setDisablePw(""); say(true, "Verificación en dos pasos desactivada"); })}>Desactivar</Button>
              </div>
            </div>
          )}
          {!mfaOn && !setup && (
            <Button variant="primary" onClick={() => void run(async () => setSetup(await postJson<{ secret: string; qr: string }>("/api/auth/2fa", "POST", { action: "setup" })))}>Activar</Button>
          )}
          {!mfaOn && setup && (
            <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={setup.qr} alt="Código QR para tu app de autenticación" width={220} height={220} className="rounded-lg bg-white p-2" />
              <div className="space-y-3 text-sm">
                <p>1. Escanea el código con tu app. Si no puedes, introduce esta clave:</p>
                <code className="block break-all rounded-lg border border-line bg-panel-2 p-2 text-xs" data-testid="mfa-secret">{setup.secret}</code>
                <p>2. Escribe el código de 6 dígitos que muestra la app:</p>
                <div className="flex gap-2">
                  <input aria-label="Código de verificación" className={`${inputCls} max-w-[10rem]`} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" />
                  <Button variant="primary" onClick={() => void run(async () => {
                    const r = await postJson<{ recoveryCodes: string[] }>("/api/auth/2fa", "POST", { action: "enable", code });
                    setCodes(r.recoveryCodes); setMfaOn(true); setSetup(null); setCode("");
                  })}>Confirmar</Button>
                </div>
              </div>
            </div>
          )}
          {codes && (
            <div className="rounded-xl border border-needs/40 bg-needs/10 p-4 text-sm" data-testid="recovery-codes">
              <p className="font-semibold">Guarda estos códigos de recuperación en un lugar seguro.</p>
              <p className="text-xs text-muted">Cada uno sirve una vez si pierdes el móvil. No se volverán a mostrar.</p>
              <ul className="mt-3 grid grid-cols-2 gap-1 font-mono">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
              <div className="mt-3 flex gap-2">
                <Button onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))}>Copiar</Button>
                <Button variant="primary" onClick={() => setCodes(null)}>Ya los he guardado</Button>
              </div>
            </div>
          )}
        </Card>

        <Card title="Contraseña" desc="Al cambiarla se cierran tus otras sesiones y te avisamos por email.">
          <div className="flex flex-wrap gap-2">
            <input aria-label="Contraseña actual" type="password" className={`${inputCls} max-w-xs`} value={current} onChange={(e) => setCurrent(e.target.value)} placeholder="Actual" autoComplete="current-password" />
            <input aria-label="Contraseña nueva" type="password" className={`${inputCls} max-w-xs`} value={next} onChange={(e) => setNext(e.target.value)} placeholder="Nueva (10+ caracteres)" autoComplete="new-password" />
            <Button onClick={() => void run(async () => { await postJson("/api/auth/password", "POST", { current, next }); setCurrent(""); setNext(""); say(true, "Contraseña cambiada. Se han cerrado tus otras sesiones."); await load(); })}>Cambiar</Button>
          </div>
        </Card>

        <Card title="Sesiones abiertas" desc="Dispositivos con tu cuenta abierta. Cierra los que no reconozcas.">
          <ul className="divide-y divide-line text-sm" data-testid="sessions">
            {sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="flex-1"><b>{device(s.userAgent)}</b>{s.current && <span className="ml-2 rounded-full bg-working/15 px-2 py-0.5 text-xs text-working">esta sesión</span>}
                  <span className="block text-xs text-muted">{s.ip ?? "IP desconocida"} · última actividad {new Date(s.lastSeenAt).toLocaleString("es-ES")}</span></span>
                {!s.current && <Button onClick={() => void run(async () => { await postJson("/api/auth/sessions", "DELETE", { id: s.id }); await load(); say(true, "Sesión cerrada"); })}>Cerrar</Button>}
              </li>
            ))}
          </ul>
          {sessions.length > 1 && <div className="mt-3"><Button variant="danger" onClick={() => void run(async () => { const r = await postJson<{ closed: number }>("/api/auth/sessions", "DELETE", { others: true }); await load(); say(true, `${r.closed} sesión(es) cerrada(s)`); })}>Cerrar todas las demás</Button></div>}
        </Card>
      </div>
    </main>
  );
}
