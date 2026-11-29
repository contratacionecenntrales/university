"use client";

import { useState } from "react";

import { RISK_ORDER, type Decision } from "@/domain/types";
import { api, type LiveSnapshot } from "@/hooks/useOffice";

import { Button, Chip, RISK_LABEL, RISK_STYLE } from "./ui";

const KIND: Record<Decision["kind"], { label: string; cls: string }> = {
  decide: { label: "Decide", cls: "bg-needs/15 text-needs" },
  approve: { label: "Approve", cls: "bg-paused/15 text-paused" },
  pick: { label: "Pick", cls: "bg-accent/15 text-accent" },
  objection: { label: "Objeción", cls: "bg-learning/15 text-learning" },
  alert: { label: "Alerta", cls: "bg-idle/20 text-muted" },
};

export function DecisionCard({ d, agentName, autoIn, onDone }: { d: Decision; agentName: string; autoIn?: number | null; onDone?: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const resolve = async (optionId: string) => {
    setBusy(optionId);
    try { await api(`/api/decisions/${encodeURIComponent(d.id)}`, "POST", { optionId }); onDone?.(); }
    catch (e) { alert((e as Error).message); } finally { setBusy(null); }
  };
  const chosen = d.resolution ? d.options.find((o) => o.id === d.resolution!.optionId) : null;
  return (
    <article className="flex h-full flex-col rounded-xl border border-line bg-panel-2 p-3">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className={`rounded-md px-1.5 py-0.5 font-semibold ${KIND[d.kind].cls}`}>{KIND[d.kind].label}</span>
        <Chip className={RISK_STYLE[d.risk]}>{RISK_LABEL[d.risk]}</Chip>
        <span className="text-muted">{agentName} · tick {d.createdTick}</span>
      </div>
      <h4 className="mt-1.5 text-sm font-semibold leading-snug">{d.title}</h4>
      <p className="mt-1 line-clamp-4 text-xs text-muted">{d.context}</p>
      {d.status === "pending" ? (
        <>
          <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
            {d.options.map((o) => (
              <Button key={o.id} variant={o.recommended ? "primary" : "default"} onClick={() => resolve(o.id)} disabled={!!busy}
                title={o.description} className="px-2.5 py-1 text-xs">
                {busy === o.id ? "…" : o.label}{o.recommended ? " ★" : ""}
              </Button>
            ))}
          </div>
          {autoIn != null && <p className="mt-2 text-[11px] text-muted">Se resolverá sola con ★ en {autoIn} ticks si nadie decide.</p>}
        </>
      ) : (
        <p className="mt-auto pt-3 text-xs">
          <span className={d.resolution?.by === "autonomy" ? "text-learning" : "text-working"}>{d.resolution?.by === "autonomy" ? "⚙ Autonomía" : "👤 Humano"}</span>
          {" → "}<b>{chosen?.label}</b>
          {d.resolution?.note && <span className="block text-muted">{d.resolution.note}</span>}
        </p>
      )}
    </article>
  );
}

export function DecisionTray({ snap }: { snap: LiveSnapshot }) {
  const [tab, setTab] = useState<"pending" | "resolved" | "experiments">("pending");
  const names = new Map(snap.agents.map((a) => [a.id, a.name]));
  const pending = snap.decisions.filter((d) => d.status === "pending").sort((a, b) => RISK_ORDER[b.risk] - RISK_ORDER[a.risk] || b.createdTick - a.createdTick);
  const resolved = snap.decisions.filter((d) => d.status === "resolved").reverse();
  const p = snap.policy;
  const autoIn = (d: Decision) => d.risk !== "critical" && RISK_ORDER[d.risk] <= RISK_ORDER[p.autoResolveMaxRisk]
    ? Math.max(0, p.autoResolveAfterTicks - (snap.metrics.tick - d.createdTick)) : null;

  return (
    <section className="rounded-2xl border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="flex gap-1" role="tablist">
          {([["pending", `Decisiones (${pending.length})`], ["resolved", "Resueltas"], ["experiments", "Tests A/B"]] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`rounded-lg px-3 py-1.5 text-sm ${tab === k ? "bg-panel-2 font-semibold" : "text-muted hover:text-fg"}`}>{l}</button>
          ))}
        </div>
        <p className="text-xs text-muted">Auto-resolución: riesgo ≤ <b>{p.autoResolveMaxRisk === "none" ? "ninguno" : RISK_LABEL[p.autoResolveMaxRisk as "low"].replace("riesgo ", "")}</b> tras {p.autoResolveAfterTicks} ticks · lo crítico siempre es humano</p>
      </div>
      <div className="p-3">
        {tab === "pending" && (pending.length === 0
          ? <p className="px-1 py-6 text-center text-sm text-muted">Nada que decidir. El equipo trabaja en piloto automático.</p>
          : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{pending.map((d) => <DecisionCard key={d.id} d={d} agentName={names.get(d.agentId) ?? d.agentId} autoIn={autoIn(d)} />)}</div>)}
        {tab === "resolved" && (resolved.length === 0
          ? <p className="px-1 py-6 text-center text-sm text-muted">Aún no hay decisiones resueltas.</p>
          : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{resolved.map((d) => <DecisionCard key={d.id} d={d} agentName={names.get(d.agentId) ?? d.agentId} />)}</div>)}
        {tab === "experiments" && (
          snap.experiments.length === 0 ? <p className="px-1 py-6 text-center text-sm text-muted">El Copywriter creará el primer experimento en el próximo ciclo.</p> : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {[...snap.experiments].reverse().map((e) => {
                const max = Math.max(0.0001, ...e.variants.map((v) => (v.sent ? v.replies / v.sent : 0)));
                return (
                  <div key={e.id} className="rounded-xl border border-line bg-panel-2 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="truncate text-sm font-semibold">{e.name}</h4>
                      <Chip className={e.status === "running" ? "text-working" : "text-muted"}>{e.status === "running" ? "en curso" : "decidido"}</Chip>
                    </div>
                    <div className="mt-2 space-y-2">
                      {e.variants.map((v) => {
                        const rate = v.sent ? v.replies / v.sent : 0;
                        return (
                          <div key={v.id} className="text-xs">
                            <div className="flex justify-between gap-2">
                              <span className="truncate"><b>{v.label}</b>{e.winnerId === v.id ? " 🏆" : ""} · {v.subject}</span>
                              <span className="shrink-0 tabular-nums text-muted">{v.replies}/{v.sent} · {(rate * 100).toFixed(1)}%</span>
                            </div>
                            <div className="mt-1 h-1.5 rounded-full bg-line"><div className="h-1.5 rounded-full bg-accent" style={{ width: `${(rate / max) * 100}%` }} /></div>
                          </div>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-[11px] text-muted">Muestra mínima por variante: {snap.policy.thresholds.minSampleForAB}</p>
                  </div>
                );
              })}
            </div>
          ))}
      </div>
    </section>
  );
}
