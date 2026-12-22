"use client";

import { useState } from "react";

import { OFFERS } from "@/domain/offers";
import { api, type LiveSnapshot } from "@/hooks/useOffice";
import type { AcqEngine } from "@/orchestrator/attribution";
import { BENCHMARKS } from "@/orchestrator/economics";

import { Chip, Modal } from "./ui";

const eur = (n: number) => `${Math.round(n).toLocaleString("es-ES")} €`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
/** Segmento con más ingreso por contacto (con muestra mínima). */
const bestSeg = (rows: readonly { key: string; contacted: number; revenuePerContact: number }[]) =>
  [...rows].filter((r) => r.contacted >= 10).sort((a, b) => b.revenuePerContact - a.revenuePerContact)[0]?.key;

function Stat({ value, label, hint, tone }: { value: string; label: string; hint?: string; tone?: "ok" | "warn" | "bad" }) {
  const color = tone === "ok" ? "text-working" : tone === "warn" ? "text-needs" : tone === "bad" ? "text-paused" : "";
  return (
    <div className="rounded-xl border border-line bg-panel-2 p-3">
      <div className={`text-xl font-semibold tabular-nums ${color}`}>{value}</div>
      <div className="text-xs text-muted">{label}</div>
      {hint && <div className="mt-1 text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

export function BusinessModal({ open, onClose, snap }: { open: boolean; onClose: () => void; snap: LiveSnapshot }) {
  const e = snap.economics;
  const u = e.unit;
  const ratioTone = u.clients === 0 ? undefined : u.ltgpToCac >= 3 ? "ok" : u.ltgpToCac >= 1 ? "warn" : "bad";
  const steps: { key: keyof typeof BENCHMARKS; label: string; from: string; to: string }[] = [
    { key: "reply", label: "Respuesta", from: "contactados", to: "respondieron" },
    { key: "book", label: "Agendado", from: "respondieron", to: "reuniones" },
    { key: "show", label: "Asistencia", from: "reuniones", to: "presentados" },
    { key: "close", label: "Cierre", from: "presentados", to: "ganados" },
  ];
  const m = e.money;
  const c = e.clients;
  const atRisk = c.atRiskList.slice(0, 6);
  return (
    <Modal open={open} onClose={onClose} title="💰 Negocio · modelo de dinero" wide>
      <div className="space-y-5">
        <GoalsSection snap={snap} />
        <NetworkSection snap={snap} />

        <section className="rounded-xl border border-learning/40 bg-learning/10 p-4" data-bottleneck={e.bottleneck.constraint}>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-learning">Cuello de botella · arregla solo esto</div>
          <h3 className="mt-1 text-lg font-semibold">{e.bottleneck.title}</h3>
          <p className="text-sm text-muted">{e.bottleneck.metric}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">{e.bottleneck.advice.map((a) => <li key={a}>{a}</li>)}</ol>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Las cuentas</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat value={String(u.clients)} label="Clientes" />
            <Stat value={eur(u.cashEur)} label="Caja cobrada" hint="altas + primera cuota + upsells" />
            <Stat value={eur(u.mrrEur)} label="MRR" hint="ingreso recurrente mensual" />
            <Stat value={eur(u.ltgpPerClientEur)} label="LTGP por cliente" hint={`beneficio bruto en ${snap.policy.economics.expectedLifetimeMonths} meses`} />
            <Stat value={eur(u.cacEur)} label="CAC" hint="coste de conseguir un cliente" />
            <Stat value={u.clients ? `${u.ltgpToCac} : 1` : "—"} label="LTGP : CAC" hint="objetivo ≥ 3 : 1" tone={ratioTone} />
            <Stat value={u.clients ? `${u.paybackMonths} meses` : "—"} label="Recuperación del CAC" />
            <Stat value={u.clients ? `${u.cash30ToCac}×` : "—"} label="Caja 30 días / CAC" hint="> 1 = el cliente se paga solo" tone={u.clients ? (u.cash30ToCac >= 1 ? "ok" : "warn") : undefined} />
          </div>
          {snap.mode === "simulation" && <p className="mt-2 text-xs text-muted">En simulación el CAC incluye los costes del sistema y {eur(snap.policy.economics.fixedCostPerDayEur)}/día de costes fijos (ajustable en la política).</p>}
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Embudo frente a referencia</h3>
          <div className="space-y-2">
            {steps.map((s) => {
              const v = e.funnel[s.key];
              const ref = BENCHMARKS[s.key];
              const ok = v >= ref;
              return (
                <div key={s.key} className="text-sm">
                  <div className="flex justify-between gap-2">
                    <span>{s.label} <span className="text-xs text-muted">({s.from} → {s.to})</span></span>
                    <span className={`tabular-nums ${ok ? "text-working" : "text-needs"}`}>{pct(v)} <span className="text-muted">/ ref. {pct(ref)}</span></span>
                  </div>
                  <div className="relative mt-1 h-2 rounded-full bg-line">
                    <div className={`h-2 rounded-full ${ok ? "bg-working" : "bg-needs"}`} style={{ width: `${Math.min(100, (v / Math.max(ref * 1.6, v)) * 100)}%` }} />
                    <div className="absolute top-[-3px] h-3.5 w-0.5 bg-fg/60" style={{ left: `${Math.min(100, (ref / Math.max(ref * 1.6, v)) * 100)}%` }} title="referencia" />
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted">
            {Object.entries(e.funnel.counts).map(([k, n]) => `${({ qualified: "cualificados", contacted: "contactados", replied: "respondieron", meeting: "reuniones", showed: "presentados", won: "ganados" } as Record<string, string>)[k]} ${n}`).join(" · ")}
          </p>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Palancas del modelo de dinero</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat value={String(m.upsells)} label="Upsells" hint={OFFERS.upsell.name} />
            <Stat value={String(m.downsells)} label="Downsells" hint="en vez de perderlo por precio" />
            <Stat value={String(m.referrals)} label="Referidos" hint="presentados por clientes" />
            <Stat value={String(m.reactivated)} label="Reactivaciones" hint="leads «casi» recuperados" />
            <Stat value={String(m.reminders)} label="Recordatorios" />
            <Stat value={e.showRatePct === null ? "—" : `${e.showRatePct}%`} label="Asistencia" hint={`${m.noShows} ausencias (se reagendan una vez)`} />
            <Stat value={e.speedToLead === null ? "—" : e.speedToLead < 1 ? "inmediata" : `${e.speedToLead} ${snap.mode === "simulation" ? (e.speedToLead === 1 ? "ciclo" : "ciclos") : "min"}`} label="Velocidad de respuesta" hint="de la respuesta del lead a la primera acción" />
            <Stat value={String(e.funnel.counts.won)} label="Ganados (total)" />
          </div>
        </section>

        <section data-testid="clients-section">
          <h3 className="mb-2 text-sm font-semibold">Clientes y retención</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat value={String(c.active)} label="Activos" />
            <Stat value={String(c.churned)} label="Bajas" hint={`${c.churnRatePct}% del total`} tone={c.churnRatePct > 10 ? "warn" : undefined} />
            <Stat value={String(c.atRisk)} label="En riesgo" hint="salud < 40: llamada de éxito" tone={c.atRisk ? "bad" : undefined} />
            <Stat value={c.avgHealth === null ? "—" : `${c.avgHealth}/100`} label="Salud media" tone={c.avgHealth === null ? undefined : c.avgHealth >= 60 ? "ok" : "warn"} />
            <Stat value={eur(m.recurringCash)} label="Cobros recurrentes" hint="cuotas mensuales cobradas" />
            <Stat value={String(c.annual)} label="Pago anual" hint="12 meses por el precio de 10, por adelantado" />
            <Stat value={String(c.testimonials)} label="Testimonios" hint="prueba social para cerrar" />
            <Stat value={String(m.inbound)} label="Leads entrantes" hint="lead magnet" />
          </div>
          {atRisk.length > 0 && <p className="mt-2 text-xs text-paused">En riesgo: {atRisk.map((x) => `${x.company} (${x.health})`).join(", ")}</p>}
          <RetentionPanel snap={snap} />
        </section>

        {e.offerTest && (
          <section data-testid="offer-test">
            <h3 className="mb-2 text-sm font-semibold">Test de oferta · {e.offerTest.status === "decided" ? "decidido" : "en curso"}</h3>
            <table className="w-full text-sm tabular-nums">
              <thead className="text-left text-xs text-muted"><tr><th className="py-1">Variante</th><th>Ofertas</th><th>Cierres</th><th>Cierre</th><th>Ingreso/oferta</th></tr></thead>
              <tbody>
                {e.offerTest.variants.map((v) => (
                  <tr key={v.id} className={`border-t border-line ${e.offerTest?.winnerId === v.id ? "text-working" : ""}`}>
                    <td className="py-1">{e.offerTest?.winnerId === v.id ? "★ " : ""}{v.label}</td>
                    <td>{v.offered}</td><td>{v.won}</td><td>{v.offered ? pct(v.won / v.offered) : "—"}</td>
                    <td>{v.offered ? eur(v.revenue / v.offered) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-xs text-muted">Gana la que más ingresa por cada oferta presentada, no la que más cierra.</p>
          </section>
        )}

        <EnginesSection snap={snap} />

        <section className="grid gap-4 sm:grid-cols-2" data-testid="segments">
          {([["Por fuente", e.segments.bySource], ["Por sector", e.segments.bySector]] as const).map(([title, rows]) => (
            <div key={title}>
              <h3 className="mb-2 text-sm font-semibold">{title}</h3>
              {rows.length === 0 ? <p className="text-xs text-muted">Sin datos todavía.</p> : (
                <table className="w-full text-xs tabular-nums">
                  <thead className="text-left text-muted"><tr><th className="py-1">Segmento</th><th>Contact.</th><th>Resp.</th><th>Clientes</th><th>€/contacto</th></tr></thead>
                  <tbody>
                    {rows.slice(0, 8).map((r) => (
                      <tr key={r.key} className={`border-t border-line ${r.key === bestSeg(rows) ? "text-working" : ""}`}>
                        <td className="max-w-[9rem] truncate py-1" title={r.key}>{r.key}</td><td>{r.contacted}</td><td>{pct(r.replyRate)}</td><td>{r.won}</td><td>{eur(r.revenuePerContact)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </section>

        <section data-testid="weekly-reports">
          <h3 className="mb-2 text-sm font-semibold">Informes semanales</h3>
          {e.reports.length === 0 ? <p className="text-xs text-muted">El primer informe llega al completar 7 días de trabajo.</p> : (
            <ul className="space-y-2">
              {[...e.reports].reverse().map((r) => (
                <li key={r.id} className="rounded-xl border border-line bg-panel-2 p-3 text-sm">{r.text}</li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Escalera de ofertas</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.values(OFFERS).map((o) => (
              <div key={o.id} className="rounded-xl border border-line bg-panel-2 p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <b>{o.name}</b>
                  <Chip className="text-muted">{({ attraction: "entrada", core: "principal", downsell: "downsell", upsell: "upsell" } as const)[o.kind]}</Chip>
                </div>
                <p className="mt-1 tabular-nums">{o.setup ? eur(o.setup) : "Gratis"}{o.monthly ? ` + ${eur(o.monthly)}/mes` : ""}</p>
                <p className="mt-1 text-xs text-muted">{o.promise}</p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">Precios de ejemplo en <code>src/domain/offers.ts</code>: ajústalos a tu tarifa real.</p>
        </section>
      </div>
    </Modal>
  );
}

/** Motores de captación (30 días): interesados, clientes y coste por interesado con el gasto que declaras. */
function EnginesSection({ snap }: { snap: LiveSnapshot }) {
  const en = snap.economics.engines;
  const [spend, setSpend] = useState<Record<string, string>>(() =>
    Object.fromEntries(en.rows.map((r) => [r.engine, r.spendEur ? String(r.spendEur) : ""])));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const monthlySpendEur = Object.fromEntries(Object.entries(spend).map(([k, v]) => [k, Math.max(0, Number(v) || 0)])) as Record<AcqEngine, number>;
      await api("/api/policy", "PATCH", { acquisition: { monthlySpendEur } });
    } finally { setSaving(false); }
  };
  return (
    <section data-testid="engines">
      <h3 className="mb-1 text-sm font-semibold">Motores de captación · últimos 30 días</h3>
      <p className="mb-2 text-xs text-muted">{en.advice}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-xs tabular-nums">
          <thead className="text-left text-muted"><tr><th className="py-1">Motor</th><th>Leads</th><th>Interesados</th><th>Visitas</th><th>Clientes</th><th>Gasto/mes</th><th>€/interesado</th><th>€/cliente</th></tr></thead>
          <tbody>
            {en.rows.map((r) => (
              <tr key={r.engine} className={`border-t border-line ${r.engine === en.best ? "text-working" : ""}`} data-engine={r.engine}>
                <td className="py-1">{r.label}</td><td>{r.leads}</td><td>{r.interested}</td><td>{r.visits}</td><td>{r.won}</td>
                <td><input aria-label={`Gasto mensual en ${r.label}`} inputMode="numeric" className="w-20 rounded border border-line bg-panel-2 px-1 py-0.5"
                  value={spend[r.engine] ?? ""} placeholder="0" onChange={(ev) => setSpend({ ...spend, [r.engine]: ev.target.value.replace(/[^\d.]/g, "") })} /></td>
                <td>{r.costPerInterested !== null ? eur(r.costPerInterested) : "—"}</td><td>{r.costPerWon !== null ? eur(r.costPerWon) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="mt-2 rounded-lg border border-line px-3 py-1 text-xs hover:border-accent disabled:opacity-60" disabled={saving} onClick={() => void save()}>
        {saving ? "Guardando…" : "Guardar gasto mensual"}
      </button>
    </section>
  );
}

const LOG_ICON: Record<string, string> = { auto: "⚙️", ask: "❓", report: "📈", stop: "🛑", human: "👤" };

/** Fase 3 · Director con objetivos: meta semanal, límites, ritmo, días sin intervenir, diario y parada de emergencia. */
function GoalsSection({ snap }: { snap: LiveSnapshot }) {
  const g = snap.policy.goals;
  const st = snap.goals;
  const [form, setForm] = useState({ per: String(g.interestedPerWeek), cost: String(g.maxCostPerInterestedEur), min: String(g.minDailySendCap), max: String(g.maxDailySendCap) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  const save = (enabled: boolean) => run(() => api("/api/policy", "PATCH", { goals: {
    enabled, interestedPerWeek: Math.max(1, Number(form.per) || 1), maxCostPerInterestedEur: Math.max(1, Number(form.cost) || 1),
    minDailySendCap: Math.max(0, Number(form.min) || 0), maxDailySendCap: Math.max(1, Number(form.max) || 1) } }));
  const stopped = snap.agents.some((a) => a.pausedReason === "Parada de emergencia");
  const num = (k: keyof typeof form, label: string, suffix: string) => (
    <label className="text-xs text-muted">{label}
      <div className="mt-0.5 flex items-center gap-1"><input aria-label={label} inputMode="numeric" className="w-20 rounded border border-line bg-panel-2 px-2 py-1 text-sm text-fg"
        value={form[k]} onChange={(ev) => setForm({ ...form, [k]: ev.target.value.replace(/[^\d]/g, "") })} />{suffix}</div>
    </label>
  );
  const pace = Math.min(100, st.pacePct);
  return (
    <section className="rounded-xl border border-accent/40 bg-accent/5 p-4" data-testid="goals">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">🎯 Objetivo y piloto automático</h3>
        <Chip>{st.enabled ? "Director activo" : "Director apagado"}</Chip>
        <span className="ml-auto text-xs text-muted" data-testid="days-without-human">Días sin que intervengas: <b className={st.daysWithoutHuman >= 7 ? "text-working" : "text-fg"}>{st.daysWithoutHuman}</b> / 7</span>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <div className="text-2xl font-semibold tabular-nums">{st.last7} <span className="text-sm text-muted">/ {st.goal} interesados en 7 días</span></div>
          <div className="mt-1 h-2 rounded-full bg-line"><div className={`h-2 rounded-full ${st.pacePct >= 100 ? "bg-working" : st.pacePct >= 80 ? "bg-needs" : "bg-paused"}`} style={{ width: `${pace}%` }} /></div>
          <div className="mt-1 text-xs text-muted">Ritmo {st.pacePct} % · cuota diaria {st.dailySendCap}</div>
        </div>
        <div className="text-sm">
          <div className="tabular-nums">{st.costPerInterested !== null ? eur(st.costPerInterested) : "—"} <span className="text-xs text-muted">por interesado (máx. {eur(st.maxCostPerInterestedEur)})</span></div>
          <div className="text-xs text-muted">Gasto semanal declarado: {eur(st.weeklySpendEur)}</div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {stopped
            ? <button className="rounded-lg border border-working px-3 py-1.5 text-sm" disabled={busy} onClick={() => void run(() => api("/api/engine", "POST", { action: "resume_all" }))}>▶ Reanudar todo</button>
            : <button className="rounded-lg bg-paused px-3 py-1.5 text-sm font-semibold text-white" disabled={busy} onClick={() => void run(() => api("/api/engine", "POST", { action: "emergency_stop" }))}>🛑 Parada de emergencia</button>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {num("per", "Interesados por semana", "")}
        {num("cost", "Máx. € por interesado", "€")}
        {num("min", "Envíos/día mínimo", "")}
        {num("max", "Envíos/día máximo", "")}
        <button className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void save(true)}>{st.enabled ? "Guardar objetivo" : "Activar director"}</button>
        {st.enabled && <button className="rounded-lg border border-line px-3 py-1.5 text-sm" disabled={busy} onClick={() => void save(false)}>Apagar</button>}
      </div>
      <p className="mt-2 text-xs text-muted">Cada día compara el ritmo con el objetivo. Solo, y dentro de esos límites, sube o baja la cuota de envíos y propone apagar fuentes que no responden. Lo que mueve dinero te lo pregunta siempre.</p>
      {err && <p className="mt-1 text-xs text-paused" role="alert">{err}</p>}
      {st.log.length > 0 && (
        <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line bg-panel p-2 text-xs" data-testid="director-log">
          {st.log.map((l, i) => <li key={`${l.at}-${i}`}><span className="text-muted">{new Date(l.at).toLocaleDateString("es-ES")} {LOG_ICON[l.kind]}</span> {l.text}</li>)}
        </ul>
      )}
    </section>
  );
}

const RESULTS: Record<"success_call" | "upsell", { id: "done" | "sold" | "declined" | "no_answer"; label: string }[]> = {
  success_call: [{ id: "done", label: "Hecha" }, { id: "no_answer", label: "No contesta" }],
  upsell: [{ id: "sold", label: "Vendida" }, { id: "declined", label: "No quiere" }, { id: "no_answer", label: "No contesta" }],
};

/** Fase 3 · riesgo de baja con motivos (antes de que ocurra) y tareas de llamada de éxito / ampliación. */
function RetentionPanel({ snap }: { snap: LiveSnapshot }) {
  const r = snap.retention;
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const done = async (clientId: string, taskId: string, result: string) => {
    setBusy(taskId); setErr(null);
    try { await api(`/api/clients/${encodeURIComponent(clientId)}/task`, "POST", { taskId, result }); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(null); }
  };
  return (
    <div className="mt-3 space-y-2" data-testid="retention">
      {r.atRisk.length > 0 && (
        <ul className="space-y-1 text-xs">
          {r.atRisk.map((x) => <li key={x.id}><b className={x.score >= 60 ? "text-paused" : "text-needs"}>Riesgo {x.score}</b> · {x.company}: {x.reasons.join(" · ") || `salud ${x.health}`}</li>)}
        </ul>
      )}
      {r.tasks.length > 0 && (
        <ul className="space-y-1.5" data-testid="client-tasks">
          {r.tasks.map(({ clientId, company, task }) => (
            <li key={task.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel p-2 text-sm">
              <span>{task.kind === "upsell" ? "💡 Ampliar" : "📞 Llamada de éxito"} · <b>{company}</b></span>
              <span className="text-xs text-muted">{task.reason}</span>
              <span className="ml-auto flex gap-1">{RESULTS[task.kind].map((o) => (
                <button key={o.id} className="rounded border border-line px-2 py-0.5 text-xs disabled:opacity-50" disabled={busy === task.id} onClick={() => void done(clientId, task.id, o.id)}>{o.label}</button>
              ))}</span>
            </li>
          ))}
        </ul>
      )}
      {!r.signalsConnected && snap.mode === "live" && (
        <p className="text-xs text-muted">Conecta las señales de tus clientes (uso, NPS, pagos fallidos, incidencias) con el webhook de eventos <code>type: &quot;signal&quot;</code> para detectar bajas antes de que ocurran. Sin señales, solo se usa el encaje y lo que apuntes.</p>
      )}
      {err && <p className="text-xs text-paused" role="alert">{err}</p>}
    </div>
  );
}

/** Fase 3 · lo que funciona en otras empresas de tus sectores (anónimo, mínimo 3 empresas por dato). */
function NetworkSection({ snap }: { snap: LiveSnapshot }) {
  const n = snap.network;
  const pol = snap.policy.network;
  const [busy, setBusy] = useState(false);
  const toggle = async (k: "share" | "use") => { setBusy(true); try { await api("/api/policy", "PATCH", { network: { [k]: !pol[k] } }); } finally { setBusy(false); } };
  const sectors = Object.entries(n?.sectors ?? {}).slice(0, 6);
  return (
    <section data-testid="network">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">🌐 Lo que funciona en otras empresas</h3>
        <span className="text-xs text-muted">{n ? `${n.contributors} empresas aportan · actualizado ${new Date(n.updatedAt).toLocaleDateString("es-ES")}` : "Aún sin datos de la red"}</span>
        <label className="ml-auto flex items-center gap-1 text-xs"><input type="checkbox" checked={pol.share} disabled={busy} onChange={() => void toggle("share")} /> Aportar mis cifras (anónimas)</label>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={pol.use} disabled={busy} onChange={() => void toggle("use")} /> Usar la red</label>
      </div>
      {sectors.length ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {sectors.map(([sector, s]) => (
            <div key={sector} className="rounded-lg border border-line bg-panel p-2 text-xs">
              <b className="text-sm">{sector}</b>
              {s.angles.slice(0, 3).map((a) => <div key={a.family}>✉ {a.label}: <b>{(a.replyRate * 100).toFixed(1)} %</b> de respuesta <span className="text-muted">({a.companies} empresas)</span></div>)}
              {s.techniques.slice(0, 2).map((t) => <div key={t.id}>📞 {t.label}: <b>{Math.round(t.yesRate * 100)} %</b> de «sí» <span className="text-muted">(×{t.lift.toFixed(1)})</span></div>)}
            </div>
          ))}
        </div>
      ) : <p className="text-xs text-muted">Solo se muestra un dato cuando lo respaldan al menos 3 empresas distintas. Nunca se comparten nombres, emails ni textos: solo contadores por sector.</p>}
    </section>
  );
}
