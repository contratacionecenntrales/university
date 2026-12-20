"use client";

import { useMemo, useState } from "react";

import type { AgentEvent } from "@/domain/types";
import { useOffice } from "@/hooks/useOffice";

import { AgentPanel } from "./AgentPanel";
import { AutonomyModal } from "./AutonomyModal";
import { BrainModal } from "./BrainModal";
import { BusinessModal } from "./BusinessModal";
import { DecisionTray } from "./DecisionTray";
import { HandoffModal } from "./HandoffModal";
import { JarvisPanel } from "./JarvisPanel";
import { OfficeMap, type MapFilters } from "./OfficeMap";
import { TopBar } from "./TopBar";
import { STATUS_LABEL, STATUS_VAR, StatusPill } from "./ui";
import { VaultModal } from "./VaultModal";

const EVENT_ICON: Partial<Record<AgentEvent["type"], string>> = {
  email_sent: "✉", email_bounced: "⚠", spam_complaint: "⛔", reply: "↩", call: "☎", meeting_booked: "📅", learning: "✦",
  anomaly: "⚠", decision_created: "?", decision_resolved: "✓", error: "✕", instruction: "👤", chat: "💬", lead_moved: "→",
};

export function OfficeApp() {
  const { snap, connected } = useOffice();
  const [selected, setSelected] = useState<string | null>(null);
  // Enlace del email de aviso: /app?interesados=<leadId> abre la bandeja con esa ficha
  const [focus] = useState<string | null>(() => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("interesados")));
  const [modal, setModal] = useState<"brain" | "vault" | "autonomy" | "business" | "handoff" | null>(() => (focus ? "handoff" : null));
  const [filters, setFilters] = useState<MapFilters>({ zone: "all", status: "all" });
  const [side, setSide] = useState<"jarvis" | "activity">("jarvis");
  const names = useMemo(() => new Map(snap?.agents.map((a) => [a.id, a.name]) ?? []), [snap?.agents]);

  if (!snap) {
    return <div className="grid min-h-dvh place-items-center text-sm text-muted">Conectando con la oficina…</div>;
  }
  const feed = [...snap.recentEvents].filter((e) => e.type !== "lead_moved").reverse().slice(0, 40);

  return (
    <div className="min-h-dvh">
      <TopBar snap={snap} connected={connected} filters={filters} setFilters={setFilters}
        onOpenBrain={() => setModal("brain")} onOpenVault={() => setModal("vault")} onOpenAutonomy={() => setModal("autonomy")} onOpenBusiness={() => setModal("business")} onOpenHandoff={() => setModal("handoff")} />
      {snap.mode === "live" && snap.connectors.some((c) => c.mode === "off" && c.id !== "crm") && (
        <div className="mx-auto mt-3 flex max-w-[1600px] flex-wrap items-center gap-2 rounded-xl border border-needs/40 bg-needs/10 px-4 py-2 text-sm text-needs" role="status" data-testid="disconnected-banner">
          <span>Sin conectar: {snap.connectors.filter((c) => c.mode === "off" && c.id !== "crm").map((c) => c.label).join(", ")}. Los agentes que los necesitan esperan; no se simula nada.</span>
          <a href="/app/settings?tab=connections" className="font-semibold underline">Conectar canales</a>
        </div>
      )}

      <main className="mx-auto grid max-w-[1600px] gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <section className="rounded-2xl border border-line bg-panel p-2">
          <OfficeMap snap={snap} selected={selected} onSelect={setSelected} filters={filters}
            onOpenBrain={() => setModal("brain")} onOpenVault={() => setModal("vault")} />
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-2 text-xs text-muted">
            {(Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[]).map((s) => (
              <span key={s} className="flex items-center gap-1.5"><i className="size-2 rounded-full" style={{ background: STATUS_VAR[s] }} />{STATUS_LABEL[s]}</span>
            ))}
          </div>
        </section>

        <aside className="flex h-[720px] min-h-[420px] flex-col rounded-2xl border border-line bg-panel">
          <div className="flex border-b border-line" role="tablist">
            {([["jarvis", "🤖 Jarvis"], ["activity", "Actividad en vivo"]] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={side === k} onClick={() => setSide(k)}
                className={`flex-1 px-4 py-2.5 text-sm ${side === k ? "border-b-2 border-learning font-semibold" : "text-muted hover:text-fg"}`}>
                {l}{k === "jarvis" && snap.jarvis.proposals.length > 0 && <span className="ml-1.5 rounded-full bg-needs px-1.5 text-[11px] text-black">{snap.jarvis.proposals.length}</span>}
              </button>
            ))}
          </div>
          {side === "jarvis" ? <JarvisPanel snap={snap} /> : (
          <ul className="flex-1 space-y-2 overflow-y-auto px-4 py-3 text-[13px]">
            {feed.length === 0 && <li className="text-muted">Pulsa <b>▶ Paso</b> o activa el <b>Auto-Pilot 24/7</b> para que el equipo empiece a trabajar.</li>}
            {feed.map((e) => (
              <li key={e.id} className="grid grid-cols-[18px_1fr] gap-2">
                <span className={e.type === "anomaly" || e.type === "error" || e.type === "spam_complaint" ? "text-paused" : e.type === "learning" ? "text-learning" : "text-muted"}>{EVENT_ICON[e.type] ?? "•"}</span>
                <span>
                  <button className="font-medium hover:underline" onClick={() => setSelected(e.agentId)}>{names.get(e.agentId) ?? e.agentId}</button>
                  <span className="text-muted"> · #{e.tick}</span><br />{e.message}
                </span>
              </li>
            ))}
          </ul>
          )}
        </aside>

        {/* Lista accesible de agentes (útil en móvil, donde el mapa es pequeño) */}
        <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden">
          {snap.agents.map((a) => (
            <button key={a.id} onClick={() => setSelected(a.id)} className="rounded-xl border border-line bg-panel p-3 text-left">
              <div className="truncate text-sm font-semibold">{a.name}</div>
              <div className="mt-1"><StatusPill status={a.status} /></div>
            </button>
          ))}
        </section>

        <div className="xl:col-span-2"><DecisionTray snap={snap} /></div>
      </main>

      <AgentPanel agentId={selected} version={snap.metrics.tick + snap.decisions.length} onClose={() => setSelected(null)} />
      <BrainModal open={modal === "brain"} onClose={() => setModal(null)} agents={snap.agents} version={snap.metrics.tick} />
      <VaultModal open={modal === "vault"} onClose={() => setModal(null)} snap={snap} />
      <AutonomyModal open={modal === "autonomy"} onClose={() => setModal(null)} snap={snap} />
      <BusinessModal open={modal === "business"} onClose={() => setModal(null)} snap={snap} />
      <HandoffModal open={modal === "handoff"} onClose={() => setModal(null)} snap={snap} focus={focus} />
    </div>
  );
}
