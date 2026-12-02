"use client";

import Link from "next/link";
import { useState } from "react";

import { BRAND } from "@/lib/brand";
import type { Me } from "@/platform/server";

import { Button, inputCls, Modal } from "../ui";

export async function postJson<T = unknown>(url: string, method: string, body?: unknown): Promise<T> {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (r.status === 401) { location.href = "/login"; throw new Error("Sesión caducada"); }
  if (!r.ok) throw new Error(data.error ?? `Error ${r.status}`);
  return data as T;
}

function daysLeft(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));
}

/** Barra de la plataforma: marca, espacio de trabajo (real o demostración), avisos de plan, ajustes y sesión. */
export function PlatformBar({ me, active = "office" }: { me: Me; active?: "office" | "settings" | "admin" | "onboarding" }) {
  const w = me.current;
  const [creating, setCreating] = useState<null | "live" | "demo">(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const resendVerify = async () => {
    try { await postJson("/api/auth/verify", "POST"); setVerifyMsg("Enlace enviado: revisa tu correo (también la carpeta de spam)."); }
    catch (e) { setVerifyMsg((e as Error).message); }
  };

  const switchTo = async (id: string) => {
    if (id === "__new_live") { setCreating("live"); setName(""); return; }
    if (id === "__new_demo") { setCreating("demo"); setName("Demo ventas"); return; }
    await postJson("/api/workspaces/switch", "POST", { id });
    location.href = "/app";
  };
  const create = async () => {
    setBusy(true); setErr(null);
    try { await postJson("/api/workspaces", "POST", { name, kind: creating }); location.href = creating === "live" ? "/app/onboarding" : "/app"; }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const logout = async () => { await postJson("/api/auth/logout", "POST"); location.href = "/login"; };
  const trial = w?.kind === "live" && w.status === "trialing" ? daysLeft(w.trialEndsAt) : null;
  const can = (p: string) => !!w?.permissions.includes(p);

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-panel px-4 py-2 text-sm" data-testid="platform-bar">
        <Link href="/app" className="flex items-center gap-2 font-semibold"><span className="grid h-7 w-7 place-items-center rounded-lg bg-accent/20 text-accent">◆</span>{BRAND.name}</Link>
        <span className="text-muted">/</span>
        {w && (
          <label className="flex items-center gap-2">
            <span className="sr-only">Espacio de trabajo</span>
            <select aria-label="Espacio de trabajo" className="max-w-[16rem] rounded-lg border border-line bg-panel-2 px-2 py-1" value={w.id} onChange={(e) => void switchTo(e.target.value)}>
              {me.workspaces.map((x) => <option key={x.id} value={x.id}>{x.name}{x.kind === "demo" ? " (demo)" : ""}</option>)}
              {!me.workspaces.some((x) => x.id === w.id) && <option value={w.id}>{w.name} (soporte)</option>}
              <option value="__new_live">+ Nueva empresa (real)</option>
              <option value="__new_demo">+ Espacio de demostración</option>
            </select>
          </label>
        )}
        {w && (w.kind === "demo"
          ? <span className="rounded-full border border-learning/50 bg-learning/15 px-2 py-0.5 text-xs font-semibold text-learning" data-testid="mode-badge">DEMOSTRACIÓN · datos simulados</span>
          : <span className="rounded-full border border-working/50 bg-working/10 px-2 py-0.5 text-xs font-semibold text-working" data-testid="mode-badge">REAL · {w.planInfo.name}</span>)}
        {trial !== null && <span className="text-xs text-needs">Prueba: {trial} día{trial === 1 ? "" : "s"}</span>}
        <nav className="ml-auto flex flex-wrap items-center gap-1">
          <Link href="/app" className={`rounded-lg px-2.5 py-1 hover:bg-panel-2 ${active === "office" ? "text-accent" : ""}`}>Oficina</Link>
          <Link href="/app/jarvis" className="rounded-lg px-2.5 py-1 hover:bg-panel-2">Jarvis</Link>
          {can("configure") || can("billing") ? <Link href="/app/settings" className={`rounded-lg px-2.5 py-1 hover:bg-panel-2 ${active === "settings" ? "text-accent" : ""}`}>Ajustes</Link> : null}
          {me.user.superAdmin && <Link href="/admin" className={`rounded-lg px-2.5 py-1 hover:bg-panel-2 ${active === "admin" ? "text-accent" : ""}`}>Plataforma</Link>}
          <Link href="/app/account" className="rounded-lg px-2.5 py-1 text-xs text-muted hover:bg-panel-2" title={me.user.email}>{me.user.name}{me.user.mfaEnabled ? "" : " · Mi cuenta"}</Link>
          <Button onClick={() => void logout()}>Salir</Button>
        </nav>
      </div>
      {!me.user.emailVerified && (
        <div className="flex flex-wrap items-center gap-2 border-b border-accent/30 bg-accent/10 px-4 py-1.5 text-xs" role="status" data-testid="verify-banner">
          <span>Confirma tu email ({me.user.email}) con el enlace que te enviamos: lo necesitas para elegir plan y recuperar la cuenta.</span>
          {verifyMsg ? <span className="text-muted">{verifyMsg}</span> : <button className="font-semibold text-accent underline" onClick={() => void resendVerify()}>Reenviar enlace</button>}
        </div>
      )}
      {w && !w.usable.ok && (
        <div className="border-b border-paused/40 bg-paused/10 px-4 py-2 text-sm text-paused" role="alert">
          {w.usable.reason} {can("billing") && <Link className="underline" href="/app/settings?tab=billing">Ir a facturación</Link>}
        </div>
      )}
      {w?.usable.ok && w.usable.reason && <div className="border-b border-needs/40 bg-needs/10 px-4 py-2 text-sm text-needs" role="status">{w.usable.reason}</div>}
      {w?.kind === "demo" && active === "office" && (
        <div className="border-b border-learning/30 bg-learning/10 px-4 py-1.5 text-xs text-learning">
          Espacio de demostración para enseñar el producto: todo es simulado y no se contacta a nadie. Para trabajar con datos reales, crea una empresa real en el selector.
        </div>
      )}
      <Modal open={creating !== null} onClose={() => setCreating(null)} title={creating === "live" ? "Nueva empresa (datos reales)" : "Nuevo espacio de demostración"}>
        <div className="space-y-3">
          <p className="text-sm text-muted">{creating === "live"
            ? "Un espacio real empieza vacío: conectas tus canales (email, fuentes de leads, calendario...) y los agentes trabajan con datos reales. Incluye 14 días de prueba."
            : "Un espacio simulado con datos ficticios para enseñar el producto en reuniones de venta. No contacta a nadie y no consume tu plan."}</p>
          <label className="block space-y-1 text-sm"><span>Nombre</span>
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
          </label>
          {err && <p className="text-sm text-paused" role="alert">{err}</p>}
          <div className="flex justify-end gap-2"><Button onClick={() => setCreating(null)}>Cancelar</Button><Button variant="primary" disabled={busy || name.trim().length < 2} onClick={() => void create()}>{busy ? "Creando…" : "Crear"}</Button></div>
        </div>
      </Modal>
    </>
  );
}
