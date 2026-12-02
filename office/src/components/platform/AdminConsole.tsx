"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "../ui";

import { postJson } from "./PlatformBar";

interface Overview {
  users: number; workspaces: number; live: number; demo: number; trialing: number; paying: number; mrrEur: number; loadedEngines: number;
  aiCostUsdMonth: number;
  list: { id: string; name: string; kind: string; plan: string; status: string; suspended: boolean; trialEndsAt: string | null; createdAt: string; members: number; owner: string | null;
    usage: { costUsd: number; sends: number; leads: number; meetings: number; capUsd: number | null } | null }[];
}

/** Consola de la plataforma (superadministradores): empresas, ingresos y acciones de soporte. */
export function AdminConsole() {
  const [o, setO] = useState<Overview | null>(null);
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => setO(await (await fetch("/api/admin/overview", { cache: "no-store" })).json()), []);
  useEffect(() => { void load(); }, [load]);
  const act = async (id: string, patch: Record<string, unknown>) => {
    setMsg(null);
    try { await postJson(`/api/admin/workspaces/${id}`, "PATCH", patch); await load(); } catch (e) { setMsg((e as Error).message); }
  };
  const enter = async (id: string) => { await postJson("/api/workspaces/switch", "POST", { id }); location.href = "/app"; };
  if (!o) return <p className="p-8 text-sm text-muted">Cargando…</p>;
  const rows = o.list.filter((w) => !q || `${w.name} ${w.owner ?? ""} ${w.id}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="text-2xl font-semibold">Plataforma</h1>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        {([["MRR", `${o.mrrEur.toLocaleString("es-ES")} €`], ["De pago", o.paying], ["En prueba", o.trialing], ["Empresas reales", o.live], ["Demos", o.demo], ["Usuarios", o.users], ["Motores cargados", o.loadedEngines], ["IA este mes", `${o.aiCostUsdMonth} $`]] as const).map(([l, v]) => (
          <div key={l} className="rounded-xl border border-line bg-panel p-3"><div className="text-xl font-semibold tabular-nums">{v}</div><div className="text-xs text-muted">{l}</div></div>
        ))}
      </div>
      <div className="mt-6 flex items-center gap-2">
        <input aria-label="Buscar" className="w-full max-w-sm rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm" placeholder="Buscar empresa, email o id" value={q} onChange={(e) => setQ(e.target.value)} />
        {msg && <span className="text-sm text-paused">{msg}</span>}
      </div>
      <div className="mt-3 overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-panel text-left text-xs text-muted"><tr><th className="p-2">Empresa</th><th>Tipo</th><th>Plan</th><th>Estado</th><th>Usuarios</th><th>Uso del mes</th><th>Alta</th><th className="p-2 text-right">Acciones</th></tr></thead>
          <tbody>
            {rows.map((w) => (
              <tr key={w.id} className="border-t border-line" data-ws={w.id}>
                <td className="p-2"><b>{w.name}</b><div className="text-xs text-muted">{w.owner ?? "—"} · {w.id}</div></td>
                <td>{w.kind === "demo" ? "demo" : "real"}</td>
                <td>
                  <select aria-label={`Plan de ${w.name}`} className="rounded border border-line bg-panel-2 px-1 py-0.5" value={w.plan} onChange={(e) => void act(w.id, { plan: e.target.value })}>
                    <option value="starter">Starter</option><option value="growth">Growth</option><option value="scale">Scale</option>
                  </select>
                </td>
                <td className={w.suspended ? "text-paused" : w.status === "active" ? "text-working" : "text-needs"}>
                  {w.suspended ? "suspendida" : ({ trialing: "en prueba", active: "activa", past_due: "pago pendiente", canceled: "cancelada" } as Record<string, string>)[w.status] ?? w.status}{w.status === "trialing" && w.trialEndsAt ? ` (hasta ${new Date(w.trialEndsAt).toLocaleDateString("es-ES")})` : ""}
                </td>
                <td className="tabular-nums">{w.members}</td>
                <td className="text-xs tabular-nums">{w.usage ? <>IA {w.usage.costUsd} ${w.usage.capUsd ? ` / ${w.usage.capUsd}` : ""} · {w.usage.sends} envíos · {w.usage.meetings} reuniones</> : "—"}</td>
                <td className="text-xs">{new Date(w.createdAt).toLocaleDateString("es-ES")}</td>
                <td className="space-x-1 p-2 text-right whitespace-nowrap">
                  <Button onClick={() => void enter(w.id)}>Entrar</Button>
                  {w.kind === "live" && <Button onClick={() => void act(w.id, { extendTrialDays: 14 })}>+14 días</Button>}
                  <Button variant={w.suspended ? "default" : "danger"} onClick={() => void act(w.id, { suspended: !w.suspended })}>{w.suspended ? "Reactivar" : "Suspender"}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted">«Entrar» abre el espacio como soporte (rol administrador) y queda registrado en la auditoría de esa empresa.</p>
    </main>
  );
}
