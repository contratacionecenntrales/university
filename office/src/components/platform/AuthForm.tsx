"use client";

import Link from "next/link";
import { useState } from "react";

import { inputCls } from "../ui";

import { postJson } from "./PlatformBar";

type Mode = "login" | "signup";

export function AuthForm({ mode, next, invite }: { mode: Mode; next?: string; invite?: { token: string; email: string; workspaceName: string; existingUser: boolean } }) {
  const [email, setEmail] = useState(invite?.email ?? "");
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [password, setPassword] = useState("");
  const [kind, setKind] = useState<"live" | "demo">("live");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (mode === "login") {
        if (challenge) {
          await postJson("/api/auth/2fa/verify", "POST", { challenge, code: mfaCode });
        } else {
          const r = await postJson<{ mfaRequired?: boolean; challenge?: string }>("/api/auth/login", "POST", { email, password });
          if (r.mfaRequired && r.challenge) { setChallenge(r.challenge); setBusy(false); return; }
        }
        if (invite) await postJson(`/api/invites/${invite.token}`, "POST");
        location.href = invite ? "/app" : safeNext;
      } else {
        await postJson("/api/auth/signup", "POST", {
          email, name, password, acceptTerms: terms,
          ...(invite ? { inviteToken: invite.token } : { company, kind }),
        });
        location.href = invite ? "/app" : kind === "live" ? "/app/onboarding" : "/app";
      }
    } catch (e2) {
      setErr((e2 as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
      {challenge && (
        <div className="space-y-2">
          <label className="block space-y-1 text-sm"><span>Código de verificación</span>
            <input className={inputCls} value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus /></label>
          <p className="text-xs text-muted">Escribe el código de 6 dígitos de tu app de autenticación o uno de tus códigos de recuperación.</p>
        </div>
      )}
      <div className={challenge ? "hidden" : "space-y-4"}>
      {invite && <p className="rounded-lg border border-accent/40 bg-accent/10 p-3 text-sm">Te han invitado a <b>{invite.workspaceName}</b>.</p>}
      {mode === "signup" && (
        <label className="block space-y-1 text-sm"><span>Tu nombre</span>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={120} />
        </label>
      )}
      <label className="block space-y-1 text-sm"><span>Email de trabajo</span>
        <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required readOnly={!!invite} />
      </label>
      <div className="space-y-1">
        <label className="block space-y-1 text-sm"><span>Contraseña</span>
          <input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "signup" ? 10 : undefined}
            aria-describedby={mode === "signup" ? "pw-hint" : undefined} />
        </label>
        {mode === "signup" && <p id="pw-hint" className="text-xs text-muted">Mínimo 10 caracteres, con letras y números.</p>}
        {mode === "login" && <p className="text-right text-xs"><Link className="text-accent underline" href="/forgot-password">¿Olvidaste tu contraseña?</Link></p>}
      </div>
      {mode === "signup" && !invite && (
        <>
          <label className="block space-y-1 text-sm"><span>Empresa</span>
            <input className={inputCls} value={company} onChange={(e) => setCompany(e.target.value)} autoComplete="organization" required maxLength={120} />
          </label>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-1 text-sm">¿Cómo quieres empezar?</legend>
            {([["live", "Con mi empresa real", "Conectas tus canales y los agentes trabajan con datos reales. 14 días de prueba."],
              ["demo", "Ver una demostración", "Espacio simulado con datos ficticios para conocer el producto."]] as const).map(([k, t, d]) => (
              <label key={k} className={`cursor-pointer rounded-xl border p-3 text-sm ${kind === k ? "border-accent bg-accent/10" : "border-line bg-panel-2"}`}>
                <input type="radio" name="kind" className="sr-only" checked={kind === k} onChange={() => setKind(k)} />
                <b>{t}</b><br /><span className="text-xs text-muted">{d}</span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      {mode === "signup" && (
        <label className="flex items-start gap-2 text-xs text-muted">
          <input type="checkbox" className="mt-0.5" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span>Acepto los <Link className="underline" href="/legal/terminos" target="_blank">términos del servicio</Link> y la <Link className="underline" href="/legal/privacidad" target="_blank">política de privacidad</Link>.</span>
        </label>
      )}
      </div>
      {err && <p className="rounded-lg border border-paused/40 bg-paused/10 p-2 text-sm text-paused" role="alert">{err}</p>}
      <button type="submit" disabled={busy} className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
        {busy ? "Un momento…" : challenge ? "Verificar" : mode === "login" ? "Entrar" : invite ? "Unirme al equipo" : "Crear cuenta"}
      </button>
      <p className="text-center text-sm text-muted">
        {mode === "login"
          ? <>¿No tienes cuenta? <Link className="text-accent underline" href={invite ? `/invite/${invite.token}?signup=1` : "/signup"}>Crea una</Link></>
          : <>¿Ya tienes cuenta? <Link className="text-accent underline" href={invite ? `/invite/${invite.token}` : "/login"}>Entra</Link></>}
      </p>
    </form>
  );
}

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <Link href="/" className="mb-6 flex items-center justify-center gap-2 text-lg font-semibold"><span className="grid h-8 w-8 place-items-center rounded-lg bg-accent/20 text-accent">◆</span>{process.env.NEXT_PUBLIC_BRAND_NAME ?? "Atlas IA"}</Link>
        <div className="rounded-2xl border border-line bg-panel p-6 shadow-xl">
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </main>
  );
}
