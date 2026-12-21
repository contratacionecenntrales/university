"use client";

import { useEffect, useState } from "react";

import type { AutonomyPolicy } from "@/domain/types";
import { api, type LiveSnapshot } from "@/hooks/useOffice";

import { Button, inputCls, Modal } from "./ui";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function AutonomyModal({ open, onClose, snap }: { open: boolean; onClose: () => void; snap: LiveSnapshot }) {
  const [p, setP] = useState<AutonomyPolicy>(snap.policy);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => { if (open) { setP(snap.policy); setConfirmReset(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaving(true);
    try { await api("/api/policy", "PATCH", { ...p, autopilot: undefined, compliance: undefined }); onClose(); }
    catch (e) { alert((e as Error).message); } finally { setSaving(false); }
  };
  const num = (v: string) => (v === "" ? 0 : Number(v));
  const t = p.thresholds;
  const g = p.growth;
  const setG = (patch: Partial<AutonomyPolicy["growth"]>) => setP({ ...p, growth: { ...g, ...patch } });
  const growthToggles: { key: "leadMagnet" | "annualOffer" | "testimonials" | "offerTesting"; title: string; hint: string }[] = [
    { key: "leadMagnet", title: "Lead magnet (auditoría gratuita)", hint: "Captación entrante: leads que piden la auditoría y van directos a agendar." },
    { key: "annualOffer", title: "Oferta de pago anual", hint: "12 meses por el precio de 10: más caja hoy, menos bajas." },
    { key: "testimonials", title: "Testimonios automáticos", hint: "Pide caso de éxito a clientes sanos y lo usa como prueba social." },
    { key: "offerTesting", title: "Test de oferta (garantía vs. precio)", hint: "Elige por ingreso por oferta, no por tasa de cierre." },
  ];

  return (
    <Modal open={open} onClose={onClose} title="⚙ Autonomy Engine · políticas">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Auto-resolver decisiones hasta riesgo" hint="Con la opción recomendada ★. Lo crítico siempre requiere humano.">
          <select className={inputCls} value={p.autoResolveMaxRisk} onChange={(e) => setP({ ...p, autoResolveMaxRisk: e.target.value as AutonomyPolicy["autoResolveMaxRisk"] })}>
            <option value="none">Nunca (todo a humano)</option><option value="low">Bajo</option><option value="medium">Medio</option><option value="high">Alto</option>
          </select>
        </Field>
        <Field label="Periodo de gracia (ticks)" hint="Tiempo para que un humano decida antes de la auto-resolución.">
          <input type="number" min={0} className={inputCls} value={p.autoResolveAfterTicks} onChange={(e) => setP({ ...p, autoResolveAfterTicks: num(e.target.value) })} />
        </Field>
        <label className="flex items-start gap-2 rounded-xl border border-line bg-panel-2 p-3 text-sm">
          <input type="checkbox" className="mt-1" checked={p.autoPauseDegradedChannels} onChange={(e) => setP({ ...p, autoPauseDegradedChannels: e.target.checked })} />
          <span><b>Pausar canales degradados</b><br /><span className="text-xs text-muted">Si rebote o spam superan el umbral, se frena el email y la fuente culpable.</span></span>
        </label>
        <label className="flex items-start gap-2 rounded-xl border border-line bg-panel-2 p-3 text-sm">
          <input type="checkbox" className="mt-1" checked={p.autoRotateWinners} onChange={(e) => setP({ ...p, autoRotateWinners: e.target.checked })} />
          <span><b>Rotar variantes ganadoras</b><br /><span className="text-xs text-muted">Con significación estadística, sin preguntar.</span></span>
        </label>
        <Field label="Cuota diaria de envíos"><input type="number" min={0} className={inputCls} value={p.dailySendCap} onChange={(e) => setP({ ...p, dailySendCap: num(e.target.value) })} /></Field>
        <Field label="Presupuesto diario (USD)" hint="Al llegar, se pausan los agentes que generan coste hasta mañana.">
          <input type="number" min={0} step="0.5" className={inputCls} value={p.dailyBudgetUsd} onChange={(e) => setP({ ...p, dailyBudgetUsd: num(e.target.value) })} />
        </Field>
        <Field label="Umbral de rebote (%)"><input type="number" min={0} step="0.1" className={inputCls} value={t.bounceRatePct} onChange={(e) => setP({ ...p, thresholds: { ...t, bounceRatePct: num(e.target.value) } })} /></Field>
        <Field label="Umbral de spam (%)"><input type="number" min={0} step="0.05" className={inputCls} value={t.spamRatePct} onChange={(e) => setP({ ...p, thresholds: { ...t, spamRatePct: num(e.target.value) } })} /></Field>
        <Field label="Caída de respuesta que alerta (%)"><input type="number" min={0} className={inputCls} value={t.replyRateDropPct} onChange={(e) => setP({ ...p, thresholds: { ...t, replyRateDropPct: num(e.target.value) } })} /></Field>
        <Field label="Muestra mínima A/B por variante"><input type="number" min={10} className={inputCls} value={t.minSampleForAB} onChange={(e) => setP({ ...p, thresholds: { ...t, minSampleForAB: num(e.target.value) } })} /></Field>
        <Field label="Director audita cada (ticks)"><input type="number" min={1} className={inputCls} value={p.directorEveryTicks} onChange={(e) => setP({ ...p, directorEveryTicks: num(e.target.value) })} /></Field>
        <Field label="Ticks por día simulado" hint="En simulación, la cuota y el presupuesto diarios se reinician cada N ticks.">
          <input type="number" min={10} className={inputCls} value={p.simTicksPerDay} onChange={(e) => setP({ ...p, simTicksPerDay: num(e.target.value) })} />
        </Field>
        <Field label="Leads activos máximos" hint="Por encima se archivan los cerrados más antiguos.">
          <input type="number" min={100} className={inputCls} value={p.maxActiveLeads} onChange={(e) => setP({ ...p, maxActiveLeads: num(e.target.value) })} />
        </Field>
        <Field label="Seguimiento tras (horas, modo real)">
          <input type="number" min={1} className={inputCls} value={p.timing.followupAfterHours} onChange={(e) => setP({ ...p, timing: { ...p.timing, followupAfterHours: num(e.target.value) } })} />
        </Field>
        <Field label="Resumen del Director cada (horas, modo real)">
          <input type="number" min={1} className={inputCls} value={p.timing.directorSummaryEveryHours} onChange={(e) => setP({ ...p, timing: { ...p.timing, directorSummaryEveryHours: num(e.target.value) } })} />
        </Field>
      </div>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Crecimiento (modelo de dinero)</h3>
      <div className="grid gap-3 sm:grid-cols-2" data-testid="growth-policy">
        {growthToggles.map((x) => (
          <label key={x.key} className="flex items-start gap-2 rounded-xl border border-line bg-panel-2 p-3 text-sm">
            <input type="checkbox" className="mt-1" checked={g[x.key]} onChange={(e) => setG({ [x.key]: e.target.checked })} />
            <span><b>{x.title}</b><br /><span className="text-xs text-muted">{x.hint}</span></span>
          </label>
        ))}
        <Field label="Leads entrantes por día (simulación)" hint="Volumen del lead magnet en modo simulado.">
          <input type="number" min={0} max={500} className={inputCls} value={g.inboundPerDay} onChange={(e) => setG({ inboundPerDay: num(e.target.value) })} />
        </Field>
        <Field label="Señal para reservar reunión (€)" hint="0 = sin señal. Con señal se presentan más, pero algunos no reservan; se descuenta del alta.">
          <input type="number" min={0} className={inputCls} value={g.depositEur} onChange={(e) => setG({ depositEur: num(e.target.value) })} />
        </Field>
      </div>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Conectores</h3>
      <ul className="grid gap-1.5 text-xs sm:grid-cols-2">
        {snap.connectors.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-panel-2 px-3 py-2">
            <span>{c.label}</span>
            <span className={c.mode === "live" ? "text-working" : "text-muted"}>{c.mode === "live" ? "● real" : "○ simulado"} · {c.detail}</span>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        {confirmReset
          ? <Button variant="danger" onClick={async () => { await api("/api/engine", "POST", { action: "reset" }); onClose(); }}>Confirmar: borrar todo y reiniciar</Button>
          : <Button variant="danger" onClick={() => setConfirmReset(true)}>Reiniciar oficina…</Button>}
        <div className="flex gap-2"><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={save} disabled={saving}>{saving ? "Guardando…" : "Guardar políticas"}</Button></div>
      </div>
    </Modal>
  );
}
