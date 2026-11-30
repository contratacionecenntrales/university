"use client";

import Link from "next/link";
import { useState } from "react";

import { inputCls } from "../ui";

import { postJson } from "./PlatformBar";

export function ForgotForm() {
  const [email, setEmail] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { setDone((await postJson<{ message: string }>("/api/auth/forgot", "POST", { email })).message); }
    catch (e2) { setErr((e2 as Error).message); } finally { setBusy(false); }
  };
  if (done) return <p className="rounded-lg border border-working/40 bg-working/10 p-3 text-sm" role="status">{done}</p>;
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <label className="block space-y-1 text-sm"><span>Email de tu cuenta</span>
        <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required /></label>
      {err && <p className="text-sm text-paused" role="alert">{err}</p>}
      <button type="submit" disabled={busy} className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Enviando…" : "Enviar enlace"}</button>
      <p className="text-center text-sm text-muted"><Link className="text-accent underline" href="/login">Volver a entrar</Link></p>
    </form>
  );
}

export function ResetForm({ token }: { token: string }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (pw !== pw2) { setErr("Las contraseñas no coinciden"); return; }
    setBusy(true);
    try { await postJson("/api/auth/reset", "POST", { token, password: pw }); setOk(true); }
    catch (e2) { setErr((e2 as Error).message); } finally { setBusy(false); }
  };
  if (ok) return <p className="text-sm" role="status">Contraseña cambiada. <Link className="font-semibold text-accent underline" href="/login" data-testid="reset-done">Entra con la nueva</Link></p>;
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <div className="space-y-1">
        <label className="block space-y-1 text-sm"><span>Contraseña nueva</span>
          <input className={inputCls} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required aria-describedby="pw-hint" /></label>
        <p id="pw-hint" className="text-xs text-muted">Mínimo 10 caracteres, con letras y números. Se cerrarán todas tus sesiones.</p>
      </div>
      <label className="block space-y-1 text-sm"><span>Repite la contraseña</span>
        <input className={inputCls} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" required /></label>
      {err && <p className="text-sm text-paused" role="alert">{err}</p>}
      <button type="submit" disabled={busy} className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Guardando…" : "Cambiar contraseña"}</button>
    </form>
  );
}
