"use client";

import { useState } from "react";

import { AGENT_STATUSES, type AgentStatus, type ZoneId } from "@/domain/types";
import { api, type LiveSnapshot } from "@/hooks/useOffice";

import type { MapFilters } from "./OfficeMap";
import { Button, fieldCls, STATUS_LABEL } from "./ui";

const SPEEDS = [{ ms: 400, label: "Turbo" }, { ms: 1000, label: "Rápido" }, { ms: 1500, label: "Normal" }, { ms: 4000, label: "Lento" }, { ms: 15000, label: "Real" }];

export function TopBar({ snap, connected, filters, setFilters, onOpenBrain, onOpenVault, onOpenAutonomy, onOpenBusiness, onOpenHandoff }: {
  snap: LiveSnapshot; connected: boolean; filters: MapFilters; setFilters: (f: MapFilters) => void;
  onOpenBrain: () => void; onOpenVault: () => void; onOpenAutonomy: () => void; onOpenBusiness: () => void; onOpenHandoff: () => void;
}) {
  const m = snap.metrics;
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } catch (e) { alert((e as Error).message); } finally { setBusy(false); } };
  const kpis: [string, string, string?][] = [
    [String(m.leadsTotal), "Leads en Vault"],
    [String(m.sentToday), snap.mode === "simulation" ? "Enviados (día sim.)" : "Enviados hoy", `cuota ${snap.policy.dailySendCap}`],
    [`${m.replyRatePct}%`, "Respuesta"],
    [`${m.bounceRatePct}%`, "Rebote", m.bounceRatePct > snap.policy.thresholds.bounceRatePct ? "alto" : undefined],
    [String(m.meetings), "Reuniones"],
    [String(m.byStage.won), "Ganados"],
    [`${Math.round(snap.economics.unit.mrrEur).toLocaleString("es-ES")} €`, "MRR", `caja ${Math.round(snap.economics.unit.cashEur).toLocaleString("es-ES")} €`],
    [snap.economics.unit.clients ? `${snap.economics.unit.ltgpToCac}:1` : "—", "LTGP:CAC", snap.economics.unit.clients && snap.economics.unit.ltgpToCac < 3 ? "bajo" : "objetivo ≥3"],
    [`$${m.costTodayUsd.toFixed(2)}`, "Coste hoy", `${(m.tokensToday / 1000).toFixed(1)}k tokens`],
    [String(m.pendingDecisions), "Decisiones", m.pendingDecisions ? "pendientes" : undefined],
  ];
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-9 place-items-center rounded-xl bg-learning/20 text-lg">🏢</div>
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold">Oficina de agentes</h1>
            <p className="flex items-center gap-2 text-xs text-muted">
              <span className={`size-2 rounded-full ${connected ? "bg-working" : "bg-paused"}`} />
              {connected ? "En vivo" : "Reconectando…"} · tick {m.tick} ·
              <span className={snap.mode === "live" ? "text-needs" : ""}>{snap.mode === "live" ? "MODO REAL" : "simulación"}</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => run(() => api("/api/engine", "POST", { action: snap.policy.autopilot ? "stop" : "start" }))} disabled={busy}
            className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold transition ${snap.policy.autopilot
              ? "border-working bg-working/15 text-working" : "border-line bg-panel hover:border-accent"}`}
            aria-pressed={snap.policy.autopilot}>
            <span className={`size-2.5 rounded-full ${snap.policy.autopilot ? "animate-pulse bg-working" : "bg-idle"}`} />
            Auto-Pilot 24/7 {snap.policy.autopilot ? "ON" : "OFF"}
          </button>
          <select aria-label="Velocidad del ciclo" className={`${fieldCls} py-1.5`} value={snap.policy.tickMs}
            onChange={(e) => run(() => api("/api/policy", "PATCH", { tickMs: Number(e.target.value) }))}>
            {SPEEDS.map((s) => <option key={s.ms} value={s.ms}>{s.label} · {s.ms >= 1000 ? `${s.ms / 1000}s` : `${s.ms}ms`}</option>)}
            {!SPEEDS.some((s) => s.ms === snap.policy.tickMs) && <option value={snap.policy.tickMs}>{snap.policy.tickMs} ms</option>}
          </select>
          <Button onClick={() => run(() => api("/api/engine", "POST", { action: "tick" }))} disabled={busy || snap.policy.autopilot} title="Ejecutar un ciclo">▶ Paso</Button>
          <Button onClick={() => run(() => api("/api/engine", "POST", { action: "tick", ticks: 25 }))} disabled={busy || snap.policy.autopilot} title="Ejecutar 25 ciclos">⏩ ×25</Button>
          <a href="/app/jarvis" className="inline-flex items-center gap-1.5 rounded-lg border border-learning bg-learning/15 px-3 py-1.5 text-sm font-semibold text-learning hover:bg-learning/25">◉ Modo Jarvis</a>
          <Button onClick={onOpenHandoff} variant={snap.handoff.some((h) => h.status === "ready") ? "primary" : "default"}>
            🔥 Interesados{snap.handoff.filter((h) => h.status === "ready").length ? ` (${snap.handoff.filter((h) => h.status === "ready").length})` : ""}
          </Button>
          <Button onClick={onOpenBusiness}>💰 Negocio</Button>
          <Button onClick={onOpenAutonomy}>⚙ Autonomía</Button>
          <Button onClick={onOpenBrain}>🧠 Shared Brain</Button>
          <Button onClick={onOpenVault}>🗄 Lead Vault</Button>
        </div>
      </div>
      <div className="flex gap-2 overflow-x-auto px-4 pb-3">
        {kpis.map(([v, l, hint]) => (
          <div key={l} className="min-w-[118px] shrink-0 rounded-xl border border-line bg-panel px-3 py-2">
            <div className="text-lg font-semibold tabular-nums">{v}</div>
            <div className="text-[11px] text-muted">{l}{hint ? <span className={hint === "alto" || hint === "bajo" || hint === "pendientes" ? " text-needs" : ""}> · {hint}</span> : null}</div>
          </div>
        ))}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <select aria-label="Filtrar zona" className={`${fieldCls} py-1.5`} value={filters.zone}
            onChange={(e) => setFilters({ ...filters, zone: e.target.value as ZoneId | "all" })}>
            <option value="all">Todas las zonas</option>
            {snap.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
          <select aria-label="Filtrar estado" className={`${fieldCls} py-1.5`} value={filters.status}
            onChange={(e) => setFilters({ ...filters, status: e.target.value as AgentStatus | "all" })}>
            <option value="all">Todos los estados</option>
            {AGENT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]} ({m.agentsByStatus[s]})</option>)}
          </select>
        </div>
      </div>
    </header>
  );
}
