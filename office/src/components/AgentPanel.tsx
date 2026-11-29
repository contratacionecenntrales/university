"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Agent, AgentEvent, Decision, SharedBrainEntry } from "@/domain/types";
import { api } from "@/hooks/useOffice";

import { DecisionCard } from "./DecisionTray";
import { Button, Chip, inputCls, SlideOver, Sparkline, STATUS_VAR, StatusPill, timeAgo } from "./ui";

interface AgentDetail {
  agent: Agent;
  rules: SharedBrainEntry[];
  events: AgentEvent[];
  decisions: Decision[];
  workingOn: { id: string; company: string; stage: string }[];
}

const CAT: Record<SharedBrainEntry["category"], string> = { rule: "Regla", knowledge: "Conocimiento", learning: "Aprendizaje", script: "Script" };

export function AgentPanel({ agentId, version, onClose }: { agentId: string | null; version: number; onClose: () => void }) {
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [chat, setChat] = useState<{ me: boolean; text: string }[]>([]);
  const [msg, setMsg] = useState("");
  const [save, setSave] = useState(false);
  const [sending, setSending] = useState(false);
  const last = useRef(0);

  const load = useCallback(async (id: string) => {
    try { setDetail(await api<AgentDetail>(`/api/agents/${id}`)); } catch { /* agente eliminado */ }
  }, []);

  useEffect(() => { setChat([]); setDetail(null); if (agentId) void load(agentId); }, [agentId, load]);
  // Refresco al llegar nuevas instantáneas: máx. 1 por segundo, con llamada final garantizada
  // (si no, la última actualización tras una ráfaga se perdería).
  useEffect(() => {
    if (!agentId) return;
    const wait = Math.max(0, 1000 - (Date.now() - last.current));
    const t = setTimeout(() => { last.current = Date.now(); void load(agentId); }, wait);
    return () => clearTimeout(t);
  }, [version, agentId, load]);

  const a = detail?.agent;
  const send = async () => {
    if (!agentId || !msg.trim()) return;
    const text = msg.trim();
    setChat((c) => [...c, { me: true, text }]);
    setMsg(""); setSending(true);
    try {
      const r = await api<{ answer: string }>(`/api/agents/${agentId}/command`, "POST", { message: text, saveAsRule: save });
      setChat((c) => [...c, { me: false, text: r.answer }]);
      setSave(false);
      void load(agentId);
    } catch (e) { setChat((c) => [...c, { me: false, text: `Error: ${(e as Error).message}` }]); }
    finally { setSending(false); }
  };
  const togglePause = async () => {
    if (!a) return;
    await api(`/api/agents/${a.id}`, "POST", { action: a.status === "paused" ? "resume" : "pause", reason: "Pausa manual desde el panel" });
    void load(a.id);
  };

  return (
    <SlideOver open={!!agentId} onClose={onClose}
      title={a ? a.name : "Cargando…"}
      subtitle={a && <span>{a.role}</span>}
      actions={a && <Button variant={a.status === "paused" ? "ok" : "danger"} onClick={togglePause}>{a.status === "paused" ? "▶ Reanudar" : "❚❚ Pausar"}</Button>}
      footer={
        <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="space-y-2">
          <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={2} placeholder={`Instrucción o pregunta para ${a?.name ?? "el agente"}…`}
            className={`${inputCls} resize-y`} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(); }} />
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Guardar como regla permanente (Shared Brain)
            </label>
            <Button type="submit" variant="primary" disabled={sending || !msg.trim()}>{sending ? "Enviando…" : "Enviar"}</Button>
          </div>
        </form>
      }>
      {!a ? <p className="text-sm text-muted">Cargando ficha…</p> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={a.status} />
            <Chip className="text-muted">{a.zone}</Chip>
            <Chip className="text-muted">capacidad {a.capacity}/tick</Chip>
            <span className="text-xs text-muted">latido hace {timeAgo(a.lastHeartbeat)}</span>
          </div>
          {a.pausedReason && <p className="rounded-lg border border-paused/40 bg-paused/10 px-3 py-2 text-sm text-paused">{a.pausedReason}</p>}
          {a.currentTask && a.status !== "paused" && <p className="text-sm"><span className="text-muted">Ahora: </span>{a.currentTask}</p>}

          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Métricas</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[[a.metrics.kpiValue, a.metrics.kpiLabel], [a.metrics.tasksTotal, "tareas"], [a.metrics.errorsTotal, "errores"],
                [`$${a.metrics.costUsdTotal.toFixed(3)}`, `${(a.metrics.tokensTotal / 1000).toFixed(1)}k tokens`]].map(([v, l]) => (
                <div key={String(l)} className="rounded-lg border border-line bg-panel-2 p-2">
                  <div className="text-base font-semibold tabular-nums">{v}</div>
                  <div className="truncate text-[11px] text-muted">{l}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2 text-xs text-muted">
              <Sparkline values={a.metrics.recent} color={STATUS_VAR[a.status]} width={220} />
              <span>tareas/tick (últimos {a.metrics.recent.length})</span>
            </div>
          </section>

          {detail.decisions.length > 0 && (
            <section>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Esperando tu decisión</h3>
              <div className="space-y-2">{detail.decisions.map((d) => <DecisionCard key={d.id} d={d} agentName={a.name} onDone={() => load(a.id)} />)}</div>
            </section>
          )}

          {detail.workingOn.length > 0 && (
            <section>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Trabajando en</h3>
              <div className="flex flex-wrap gap-1.5">{detail.workingOn.map((l) => <Chip key={l.id} className="text-muted">{l.company} · {l.stage}</Chip>)}</div>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Actividad en vivo</h3>
            <ul className="max-h-64 space-y-1.5 overflow-y-auto text-[13px]">
              {detail.events.length === 0 && <li className="text-muted">Sin actividad todavía. Pulsa ▶ Paso o activa el Auto-Pilot.</li>}
              {detail.events.map((e) => (
                <li key={e.id} className="grid grid-cols-[52px_1fr] gap-2">
                  <span className="tabular-nums text-muted">#{e.tick}</span>
                  <span className={e.type === "error" || e.type === "anomaly" ? "text-paused" : e.type === "chat" ? "text-accent" : ""}>{e.message}</span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Reglas activas</h3>
            <ul className="space-y-1.5 text-[13px]">
              {a.baseRules.map((r) => <li key={r} className="rounded-lg border border-line bg-panel-2 px-3 py-2"><span className="font-semibold text-accent">Propia</span> · {r}</li>)}
              {detail.rules.map((r) => (
                <li key={r.id} className="rounded-lg border border-line bg-panel-2 px-3 py-2">
                  <span className="font-semibold text-learning">{CAT[r.category]} · P{r.priority}</span> · <b>{r.title}</b>
                  {r.scope !== "all" && <Chip className="ml-1 text-muted">solo {r.scope.length === 1 ? "este agente" : `${r.scope.length} agentes`}</Chip>}
                  <div className="text-muted">{r.content}</div>
                </li>
              ))}
            </ul>
          </section>

          {chat.length > 0 && (
            <section>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Chat</h3>
              <div className="space-y-2 text-sm">
                {chat.map((c, i) => (
                  <div key={i} className={`max-w-[85%] whitespace-pre-wrap rounded-xl border border-line px-3 py-2 ${c.me ? "ml-auto bg-accent/15" : "bg-panel-2"}`}>{c.text}</div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </SlideOver>
  );
}
