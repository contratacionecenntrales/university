"use client";

import { useEffect, useState } from "react";

import { LEAD_STAGES, type AgentEvent, type Lead, type LeadStage } from "@/domain/types";
import { api, type LiveSnapshot } from "@/hooks/useOffice";

import { Button, Chip, inputCls, Modal } from "./ui";

export const STAGE_LABEL: Record<LeadStage, string> = {
  sourced: "Captado", enriched: "Enriquecido", verified: "Verificado", qualified: "Cualificado", contacted: "Contactado",
  replied: "Respondió", meeting: "Reunión", won: "Ganado", lost: "Perdido", disqualified: "Descartado", unsubscribed: "Baja",
};

type Row = Omit<Lead, "history"> & { historyCount: number };

export function VaultModal({ open, onClose, snap }: { open: boolean; onClose: () => void; snap: LiveSnapshot }) {
  const [stage, setStage] = useState<LeadStage | "all">("all");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ total: number; items: Row[] }>({ total: 0, items: [] });
  const [page, setPage] = useState(0);
  const [detail, setDetail] = useState<{ lead: Lead; events: AgentEvent[] } | null>(null);
  const PAGE = 40;

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const p = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) });
      if (stage !== "all") p.set("stage", stage);
      if (q) p.set("q", q);
      void api<{ total: number; items: Row[] }>(`/api/leads?${p}`).then(setRows);
    }, 200);
    return () => clearTimeout(t);
  }, [open, stage, q, page, snap.metrics.tick]);

  const names = new Map(snap.agents.map((a) => [a.id, a.name]));
  const by = snap.metrics.byStage;

  return (
    <Modal open={open} onClose={() => { setDetail(null); onClose(); }} title={`🗄 Lead Vault · ${snap.vault.total} activos${snap.vault.archived ? ` · ${snap.vault.archived} archivados` : ""} · ${snap.vault.suppressed} en supresión`} wide>
      {detail ? (
        <div className="space-y-3">
          <Button onClick={() => setDetail(null)}>← Volver</Button>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-line bg-panel-2 p-3 text-sm">
              <h3 className="text-base font-semibold">{detail.lead.company}</h3>
              <p className="text-muted">{detail.lead.sector} · {detail.lead.city} · {detail.lead.employees} empleados</p>
              <dl className="mt-2 grid grid-cols-[110px_1fr] gap-y-1">
                <dt className="text-muted">Etapa</dt><dd><Chip>{STAGE_LABEL[detail.lead.stage]}</Chip></dd>
                <dt className="text-muted">Score</dt><dd>{detail.lead.score}</dd>
                <dt className="text-muted">Contacto</dt><dd>{detail.lead.contact || "—"}</dd>
                <dt className="text-muted">Email</dt><dd className="break-all">{detail.lead.email ?? "—"}</dd>
                <dt className="text-muted">Teléfono</dt><dd>{detail.lead.phone ?? "—"}</dd>
                <dt className="text-muted">Fuente</dt><dd>{detail.lead.source}</dd>
                <dt className="text-muted">Toques</dt><dd>{detail.lead.touches}</dd>
                <dt className="text-muted">Bloqueado por</dt><dd>{detail.lead.lockedBy ? names.get(detail.lead.lockedBy) : "—"}</dd>
              </dl>
            </div>
            <div className="rounded-xl border border-line bg-panel-2 p-3">
              <h4 className="mb-2 text-sm font-semibold">Historial</h4>
              <ol className="max-h-72 space-y-1.5 overflow-y-auto text-xs">
                {[...detail.lead.history].reverse().map((h, i) => (
                  <li key={i}><span className="text-muted">{new Date(h.at).toLocaleTimeString("es-ES")} · {names.get(h.agentId) ?? h.agentId}</span><br />{h.action}{h.detail ? ` — ${h.detail}` : ""}</li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-1.5">
            <button onClick={() => { setStage("all"); setPage(0); }} className={`rounded-lg border px-2.5 py-1 text-xs ${stage === "all" ? "border-accent bg-accent/15" : "border-line text-muted"}`}>Todos {snap.vault.total}</button>
            {LEAD_STAGES.map((s) => (
              <button key={s} onClick={() => { setStage(s); setPage(0); }} className={`rounded-lg border px-2.5 py-1 text-xs ${stage === s ? "border-accent bg-accent/15" : "border-line text-muted"}`}>
                {STAGE_LABEL[s]} {by[s]}
              </button>
            ))}
            <input className={`${inputCls} ml-auto w-56`} placeholder="Buscar empresa, sector, ciudad…" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </div>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-panel-2 text-left text-xs text-muted">
                <tr>{["Empresa", "Sector", "Ciudad", "Etapa", "Score", "Canal", "Fuente", "Toques"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.items.map((l) => (
                  <tr key={l.id} className="cursor-pointer border-t border-line hover:bg-panel-2"
                    onClick={() => void api<{ lead: Lead; events: AgentEvent[] }>(`/api/leads/${l.id}`).then(setDetail)}>
                    <td className="px-3 py-2"><div className="font-medium">{l.company}</div><div className="text-xs text-muted">{l.contact || l.email || "—"}</div></td>
                    <td className="px-3 py-2 text-muted">{l.sector}</td>
                    <td className="px-3 py-2 text-muted">{l.city}</td>
                    <td className="px-3 py-2"><Chip>{STAGE_LABEL[l.stage]}</Chip></td>
                    <td className="px-3 py-2 tabular-nums">{l.score}</td>
                    <td className="px-3 py-2 text-muted">{l.channel}</td>
                    <td className="px-3 py-2 text-muted">{l.source}</td>
                    <td className="px-3 py-2 tabular-nums">{l.touches}</td>
                  </tr>
                ))}
                {!rows.items.length && <tr><td colSpan={8} className="px-3 py-8 text-center text-muted">Sin leads. Activa el Auto-Pilot o envía leads a /api/webhooks/leads.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-sm text-muted">
            <span>{rows.total} resultados</span>
            <div className="flex gap-2">
              <Button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Anterior</Button>
              <Button disabled={(page + 1) * PAGE >= rows.total} onClick={() => setPage((p) => p + 1)}>Siguiente</Button>
            </div>
          </div>
          <h4 className="mb-2 mt-4 text-sm font-semibold">Fuentes</h4>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {snap.sources.map((s) => (
              <div key={s.id} className={`rounded-xl border border-line bg-panel-2 p-3 text-xs ${s.active ? "" : "opacity-60"}`}>
                <div className="flex items-center justify-between gap-2"><b className="truncate text-sm">{s.name}</b><Chip className={s.active ? "text-working" : "text-paused"}>{s.active ? "activa" : "desactivada"}</Chip></div>
                <p className="mt-1 text-muted">{s.leads} leads · {s.sent} envíos · {s.bounces} rebotes ({s.sent ? ((s.bounces / s.sent) * 100).toFixed(1) : "0"}%)</p>
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
