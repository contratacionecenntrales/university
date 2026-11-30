"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { JarvisMessage, JarvisProposal } from "@/domain/types";
import { api, useOffice, type LiveSnapshot } from "@/hooks/useOffice";
import { useVoice, type VoiceState } from "@/hooks/useVoice";

import { RISK_LABEL, STATUS_LABEL, STATUS_VAR } from "./ui";

const C = "#5eead4"; // cian HUD
const C2 = "#38bdf8";

// ------------------------------------------------------------------ núcleo animado

function Core({ state, level, thinking, onClick }: { state: VoiceState; level: number; thinking: boolean; onClick: () => void }) {
  const mode = thinking ? "thinking" : state;
  const scale = 1 + level * 0.18;
  const glow = mode === "idle" ? 0.35 : 0.55 + level * 0.45;
  const label: Record<string, string> = { idle: "En espera", listening: "Escuchando «Jarvis»", awake: "Te escucho", speaking: "Hablando", thinking: "Procesando" };
  const ticks = Array.from({ length: 72 }, (_, i) => i);
  return (
    <button onClick={onClick} aria-label={`Núcleo de Jarvis: ${label[mode]}. Pulsa para hablar`} data-core-state={mode}
      className="group relative mx-auto block aspect-square w-[min(68vw,380px)] rounded-full outline-none focus-visible:ring-2 focus-visible:ring-teal-300">
      <svg viewBox="-200 -200 400 400" className="h-full w-full overflow-visible">
        <defs>
          <radialGradient id="coreG" cx="0" cy="0" r="1" gradientUnits="objectBoundingBox">
            <stop offset="0%" stopColor="#ecfeff" />
            <stop offset="35%" stopColor={C} />
            <stop offset="100%" stopColor="#0e7490" stopOpacity="0" />
          </radialGradient>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6" /></filter>
        </defs>
        {/* halo */}
        <circle r={120 * scale} fill={C} opacity={glow * 0.18} filter="url(#glow)" />
        {/* anillo de marcas, gira lento */}
        <g className="jv-spin-slow" style={{ transformOrigin: "0 0" }}>
          {ticks.map((i) => {
            const a = (i / 72) * Math.PI * 2, long = i % 6 === 0;
            return <line key={i} x1={Math.cos(a) * 178} y1={Math.sin(a) * 178} x2={Math.cos(a) * (long ? 164 : 171)} y2={Math.sin(a) * (long ? 164 : 171)}
              stroke={C} strokeOpacity={long ? 0.8 : 0.35} strokeWidth={long ? 2 : 1} />;
          })}
        </g>
        {/* arcos segmentados, sentido contrario */}
        <g className={mode === "thinking" ? "jv-spin-fast-rev" : "jv-spin-rev"} style={{ transformOrigin: "0 0" }}>
          <circle r={148} fill="none" stroke={C2} strokeWidth={6} strokeDasharray="60 22 14 22" strokeOpacity={0.7} />
        </g>
        <g className={mode === "thinking" ? "jv-spin-fast" : "jv-spin"} style={{ transformOrigin: "0 0" }}>
          <circle r={128} fill="none" stroke={C} strokeWidth={2} strokeDasharray="3 9" strokeOpacity={0.8} />
          <circle r={112} fill="none" stroke={C} strokeWidth={10} strokeDasharray="120 400" strokeOpacity={0.55} strokeLinecap="round" />
        </g>
        {/* onda de voz */}
        <g style={{ transform: `scale(${scale})`, transition: "transform 80ms linear" }}>
          {Array.from({ length: 48 }, (_, i) => {
            const a = (i / 48) * Math.PI * 2;
            const amp = 8 + (mode === "idle" ? 2 : level * 34) * (0.5 + 0.5 * Math.abs(Math.sin(i * 1.7 + level * 9)));
            return <line key={i} x1={Math.cos(a) * 82} y1={Math.sin(a) * 82} x2={Math.cos(a) * (82 + amp)} y2={Math.sin(a) * (82 + amp)}
              stroke={C} strokeWidth={3} strokeLinecap="round" strokeOpacity={0.85} />;
          })}
          <circle r={74} fill="none" stroke={C} strokeWidth={2} strokeOpacity={0.9} />
          <circle r={58} fill="url(#coreG)" opacity={0.55 + glow * 0.45} className={mode === "idle" ? "jv-breathe" : undefined} style={{ transformOrigin: "0 0" }} />
          <circle r={22} fill="#ecfeff" opacity={0.9} filter="url(#glow)" />
        </g>
      </svg>
      <span className="pointer-events-none absolute inset-x-0 -bottom-9 text-center text-xs font-semibold uppercase tracking-[0.3em]" style={{ color: C }}>
        {label[mode]}
      </span>
    </button>
  );
}

// ------------------------------------------------------------------ indicadores

function Gauge({ label, value, max, suffix = "", warn }: { label: string; value: number; max: number; suffix?: string; warn?: boolean }) {
  const pct = Math.max(0, Math.min(1, max ? value / max : 0));
  const r = 30, c = 2 * Math.PI * r;
  const col = warn ? "#fb7185" : C;
  return (
    <div className="flex items-center gap-3">
      <svg viewBox="0 0 80 80" className="size-16 shrink-0">
        <circle cx={40} cy={40} r={r} fill="none" stroke={col} strokeOpacity={0.15} strokeWidth={6} />
        <circle cx={40} cy={40} r={r} fill="none" stroke={col} strokeWidth={6} strokeDasharray={`${c * pct} ${c}`} strokeLinecap="round" transform="rotate(-90 40 40)" />
        <text x={40} y={44} textAnchor="middle" fontSize={14} fontWeight={700} fill={col}>{Math.round(pct * 100)}%</text>
      </svg>
      <div>
        <div className="text-[11px] uppercase tracking-[0.2em] text-teal-200/60">{label}</div>
        <div className="text-lg font-semibold tabular-nums" style={{ color: col }}>{value}{suffix}</div>
      </div>
    </div>
  );
}

function Panel({ title, children, className = "" }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`relative rounded-lg border border-teal-300/25 bg-teal-950/20 p-4 backdrop-blur-sm ${className}`}>
      <span className="absolute -left-px -top-px h-3 w-3 border-l-2 border-t-2 border-teal-300" />
      <span className="absolute -right-px -bottom-px h-3 w-3 border-b-2 border-r-2 border-teal-300" />
      <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.3em] text-teal-300/80">{title}</h2>
      {children}
    </section>
  );
}

// ------------------------------------------------------------------ pantalla

const CONFIRM = /^(si\s*,?\s*)?(confirma(do|r)?|adelante|hazlo|aprobado|apruebalo|de acuerdo)\b/;
const CANCEL = /^(no\b|cancela(r)?|anula(r)?|olvidalo|dejalo)/;
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[¿?¡!.]/g, "").trim();

/** Lo que se dice en voz alta: las primeras frases (los detalles quedan en pantalla). */
function spoken(text: string, max = 320): string {
  // Se separa por fin de frase (signo seguido de espacio), no por los puntos decimales ("0.92%")
  const sentences = text.split(/(?<=[.!?])\s+/).map((x) => x + " ");
  let out = "";
  for (const s of sentences) { if ((out + s).length > max) break; out += s; }
  return (out || text.slice(0, max)).trim();
}

function greeting(name: string): string {
  const h = new Date().getHours();
  const g = h < 6 ? "Buenas noches" : h < 14 ? "Buenos días" : h < 21 ? "Buenas tardes" : "Buenas noches";
  return `${g}${name ? `, ${name}` : ""}. Sistemas en línea.`;
}

export function JarvisHUD() {
  const { snap, connected } = useOffice();
  const [started, setStarted] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [interim, setInterim] = useState("");
  const [lastUser, setLastUser] = useState("");
  const [typed, setTyped] = useState("");
  const [showKeyboard, setShowKeyboard] = useState(false);
  const [name, setName] = useState("");
  const [clock, setClock] = useState("");
  const snapRef = useRef<LiveSnapshot | null>(null);
  snapRef.current = snap;
  const seenEvents = useRef<Set<string> | null>(null);
  const lastReplyId = useRef<string | null>(null);

  useEffect(() => { try { setName(localStorage.getItem("jarvis-name") ?? ""); } catch { /* sin almacenamiento */ } }, []);
  useEffect(() => {
    const t = () => setClock(new Date().toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    t();
    const iv = setInterval(t, 1000);
    return () => clearInterval(iv);
  }, []);

  const decideLatest = useCallback(async (approve: boolean) => {
    const p = snapRef.current?.jarvis.proposals.at(-1);
    if (!p) return false;
    await api(`/api/jarvis/proposals/${p.id}`, "POST", { approve });
    return true;
  }, []);

  const voice = useVoice({
    onCommand: (t) => { void handle(t); },
    onInterim: (t) => setInterim(t),
  });

  const handle = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    setInterim("");
    setLastUser(text);
    const n = norm(text);
    // cómo llamarte
    const named = text.match(/^\s*(?:ll[aá]mame|me llamo|mi nombre es)\s+(.{2,30}?)[.!]?\s*$/i);
    if (named) {
      const nm = named[1]!.trim();
      setName(nm);
      try { localStorage.setItem("jarvis-name", nm); } catch { /* sin almacenamiento */ }
      void voice.speak(`Entendido. Te llamaré ${nm}.`);
      return;
    }
    // confirmaciones por voz sobre la última propuesta
    if (snapRef.current?.jarvis.proposals.length && (CONFIRM.test(n) || CANCEL.test(n))) {
      const ok = CONFIRM.test(n);
      await decideLatest(ok); // Jarvis anuncia el resultado en su propio mensaje
      return;
    }
    setThinking(true);
    try { await api("/api/jarvis", "POST", { message: text }); }
    catch (e) { void voice.speak(`Ha ocurrido un problema: ${(e as Error).message}`); }
    finally { setThinking(false); }
  }, [decideLatest, voice]);

  // Leer en voz alta cada nueva respuesta de Jarvis
  const messages: JarvisMessage[] = useMemo(() => snap?.jarvis.messages ?? [], [snap?.jarvis.messages]);
  const lastJarvis = [...messages].reverse().find((m) => m.role === "jarvis");
  useEffect(() => {
    if (!snap) return;
    // Al abrir la pantalla se toma como "ya leído" lo que hubiera (aunque no haya nada): solo se leen respuestas nuevas
    if (lastReplyId.current === null) { lastReplyId.current = lastJarvis?.id ?? "none"; return; }
    if (lastJarvis && lastJarvis.id !== lastReplyId.current) {
      lastReplyId.current = lastJarvis.id;
      if (started) void voice.speak(spoken(lastJarvis.text));
    }
  }, [lastJarvis, started, voice, snap]);

  // Avisos proactivos hablados
  useEffect(() => {
    if (!snap) return;
    const important = snap.recentEvents.filter((e) => e.type === "anomaly" || (e.type === "decision_created" && ["high", "critical"].includes(String(e.payload?.risk))));
    if (!seenEvents.current) { seenEvents.current = new Set(important.map((e) => e.id)); return; }
    const fresh = important.filter((e) => !seenEvents.current!.has(e.id));
    fresh.forEach((e) => seenEvents.current!.add(e.id));
    if (fresh.length && started && !thinking) {
      const e = fresh.at(-1)!;
      void voice.speak(e.type === "anomaly" ? `Atención: ${e.message}.` : `Necesito tu criterio: ${e.message.replace(/^Decisión: /, "")}.`);
    }
  }, [snap, started, thinking, voice]);

  // Teclado: espacio = hablar, Esc = callar
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.code === "Space" && started) { e.preventDefault(); voice.pushToTalk(); }
      if (e.key === "Escape") voice.stopSpeaking();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [started, voice]);

  const start = async () => {
    setStarted(true);
    let brief = "";
    try { brief = (await api<{ briefing: string }>("/api/jarvis")).briefing; } catch { /* sin conexión */ }
    await voice.speak(`${greeting(name)} ${spoken(brief, 260)} ¿En qué te ayudo?`);
    if (voice.supported.recognition) voice.setWake(true);
  };

  if (!snap) {
    return <div className="grid min-h-dvh place-items-center bg-[#020617] text-sm tracking-[0.3em] text-teal-300">INICIANDO SISTEMAS…</div>;
  }

  const m = snap.metrics;
  const p = snap.policy;
  const pending = snap.decisions.filter((d) => d.status === "pending");
  const proposals: JarvisProposal[] = snap.jarvis.proposals;
  const ticker = snap.recentEvents.slice(-14).reverse();

  return (
    <div className="jv-root relative min-h-dvh overflow-hidden bg-[#020617] text-teal-50">
      <div className="jv-grid pointer-events-none absolute inset-0" aria-hidden />
      <div className="jv-scan pointer-events-none absolute inset-0" aria-hidden />

      {/* barra superior */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div>
          <div className="text-xl font-bold tracking-[0.5em]" style={{ color: C }}>JARVIS</div>
          <div className="text-[11px] uppercase tracking-[0.25em] text-teal-200/60">{clock}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-[0.2em]">
          <span className="rounded border border-teal-300/30 px-2 py-1"><span className={connected ? "text-emerald-300" : "text-rose-300"}>●</span> {connected ? "Enlace activo" : "Reconectando"}</span>
          <span className="rounded border border-teal-300/30 px-2 py-1">{snap.jarvis.mode === "live" ? "Claude" : "Simulación"} · tick {m.tick}</span>
          <span className="rounded border border-teal-300/30 px-2 py-1">Auto-Pilot {p.autopilot ? "ON" : "OFF"}</span>
          {voice.supported.recognition && started && (
            <button onClick={() => voice.setWake(!voice.wakeMode)} className={`rounded border px-2 py-1 ${voice.wakeMode ? "border-teal-300 bg-teal-300/15 text-teal-200" : "border-teal-300/30"}`}>
              «Jarvis» {voice.wakeMode ? "activo" : "desactivado"}
            </button>
          )}
          <Link href="/app" className="rounded border border-teal-300/30 px-2 py-1 hover:border-teal-300">← Oficina</Link>
        </div>
      </header>

      <main className="relative z-10 grid gap-4 px-5 pb-28 lg:grid-cols-[300px_1fr_340px]">
        {/* izquierda: métricas */}
        <div className="order-2 space-y-4 lg:order-1">
          <Panel title="Rendimiento">
            <div className="space-y-3">
              <Gauge label="Respuesta" value={m.replyRatePct} max={15} suffix="%" />
              <Gauge label="Rebote" value={m.bounceRatePct} max={p.thresholds.bounceRatePct * 2} suffix="%" warn={m.bounceRatePct > p.thresholds.bounceRatePct} />
              <Gauge label="Cuota diaria" value={m.sentToday} max={p.dailySendCap} />
              <Gauge label="Presupuesto" value={Math.round(m.costTodayUsd * 100) / 100} max={p.dailyBudgetUsd} suffix=" $" warn={m.costTodayUsd > p.dailyBudgetUsd * 0.8} />
            </div>
          </Panel>
          <Panel title="Negocio">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm" data-hud-business>
              <div><dt className="text-[10px] uppercase tracking-[0.2em] text-teal-200/50">MRR</dt><dd className="text-lg font-semibold tabular-nums" style={{ color: C }}>{Math.round(snap.economics.unit.mrrEur).toLocaleString("es-ES")} €</dd></div>
              <div><dt className="text-[10px] uppercase tracking-[0.2em] text-teal-200/50">LTGP:CAC</dt><dd className="text-lg font-semibold tabular-nums" style={{ color: snap.economics.unit.clients && snap.economics.unit.ltgpToCac < 3 ? "#fb7185" : C }}>{snap.economics.unit.clients ? `${snap.economics.unit.ltgpToCac}:1` : "—"}</dd></div>
            </dl>
            <p className="mt-3 text-[11px] uppercase tracking-[0.2em] text-teal-200/50">Cuello de botella</p>
            <p className="text-sm text-amber-100">{snap.economics.bottleneck.title}</p>
          </Panel>
          <Panel title="Embudo">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
              {[["Leads", m.leadsTotal], ["Cualificados", m.byStage.qualified], ["Contactados", m.byStage.contacted], ["Respondieron", m.byStage.replied],
                ["Reuniones", m.meetings], ["Ganados", m.byStage.won]].map(([k, v]) => (
                <div key={k as string}><dt className="text-[10px] uppercase tracking-[0.2em] text-teal-200/50">{k}</dt><dd className="text-lg font-semibold tabular-nums" style={{ color: C }}>{v}</dd></div>
              ))}
            </dl>
          </Panel>
        </div>

        {/* centro: núcleo + subtítulos */}
        <div className="order-1 flex min-h-[460px] flex-col items-center justify-center lg:order-2">
          {!started ? (
            <div className="text-center">
              <Core state="idle" level={0} thinking={false} onClick={start} />
              <button onClick={start} className="mt-14 rounded border border-teal-300 px-6 py-3 text-sm font-semibold uppercase tracking-[0.35em] text-teal-200 hover:bg-teal-300/10">
                Iniciar Jarvis
              </button>
              <p className="mt-3 text-xs text-teal-200/50">Activa la voz. Después di «Jarvis…» o pulsa la barra espaciadora para hablar.</p>
            </div>
          ) : (
            <>
              <Core state={voice.state} level={voice.level} thinking={thinking} onClick={() => voice.pushToTalk()} />
              <div className="mt-14 w-full max-w-2xl space-y-2 text-center" aria-live="polite">
                {(interim || lastUser) && <p className="text-sm text-teal-100/60">«{interim || lastUser}»</p>}
                {thinking ? <p className="text-base" style={{ color: C }}>Procesando…</p>
                  : lastJarvis && <p className="text-base leading-relaxed" style={{ color: C }} data-jarvis-reply>{lastJarvis.text}</p>}
                {!!lastJarvis?.actions?.length && !thinking && (
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {lastJarvis.actions.map((a, i) => <span key={i} className="rounded border border-emerald-300/40 px-2 py-0.5 text-[11px] text-emerald-200">⚙ {a.summary}</span>)}
                  </div>
                )}
                {!voice.supported.recognition && <p className="text-xs text-amber-200/70">Tu navegador no permite dictado por voz: usa el teclado ⌨ (Chrome y Edge sí lo permiten).</p>}
              </div>
            </>
          )}
        </div>

        {/* derecha: agentes, propuestas y decisiones */}
        <div className="order-3 space-y-4">
          {proposals.length > 0 && (
            <Panel title="Requiere tu confirmación" className="border-amber-300/50">
              <ul className="space-y-3">
                {proposals.map((pr) => (
                  <li key={pr.id} data-proposal={pr.id}>
                    <p className="text-sm font-medium text-amber-100">{pr.title}</p>
                    <p className="text-[11px] uppercase tracking-[0.2em] text-amber-200/60">{RISK_LABEL[pr.risk]} · di «Jarvis, confirmar» o «cancelar»</p>
                    <div className="mt-2 flex gap-2">
                      <button onClick={() => api(`/api/jarvis/proposals/${pr.id}`, "POST", { approve: true })} className="rounded border border-emerald-300/60 px-3 py-1 text-xs text-emerald-200 hover:bg-emerald-300/10">Confirmar</button>
                      <button onClick={() => api(`/api/jarvis/proposals/${pr.id}`, "POST", { approve: false })} className="rounded border border-teal-300/40 px-3 py-1 text-xs hover:bg-teal-300/10">Cancelar</button>
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Panel title={`Equipo · ${snap.agents.length} agentes`}>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12px]">
              {snap.agents.map((a) => (
                <li key={a.id} className="flex items-center gap-2 truncate" title={`${a.name}: ${STATUS_LABEL[a.status]}`}>
                  <i className="size-2 shrink-0 rounded-full" style={{ background: STATUS_VAR[a.status], boxShadow: `0 0 6px ${STATUS_VAR[a.status]}` }} />
                  <span className="truncate">{a.name}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={`Decisiones · ${pending.length}`}>
            {pending.length === 0 ? <p className="text-sm text-teal-200/50">Nada pendiente.</p> : (
              <ul className="space-y-2 text-[12px]">
                {pending.slice(0, 5).map((d) => (
                  <li key={d.id} className="border-l-2 pl-2" style={{ borderColor: d.risk === "high" || d.risk === "critical" ? "#fb7185" : d.risk === "medium" ? "#fbbf24" : C }}>
                    {d.title}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </main>

      {/* barra inferior: teclado y teletipo */}
      <footer className="fixed inset-x-0 bottom-0 z-20 border-t border-teal-300/20 bg-[#020617]/90 backdrop-blur">
        {showKeyboard && started && (
          <form className="flex gap-2 px-5 pt-3" onSubmit={(e) => { e.preventDefault(); const t = typed; setTyped(""); void handle(t); }}>
            <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Escribe a Jarvis" placeholder="Escribe a Jarvis…"
              className="flex-1 rounded border border-teal-300/40 bg-transparent px-3 py-2 text-sm text-teal-50 placeholder:text-teal-200/40 focus:border-teal-300 focus:outline-none" />
            <button className="rounded border border-teal-300 px-4 text-sm text-teal-200">Enviar</button>
          </form>
        )}
        <div className="flex items-center gap-3 px-5 py-2.5">
          {started && (
            <button onClick={() => setShowKeyboard((v) => !v)} aria-label="Teclado" className="shrink-0 rounded border border-teal-300/40 px-2 py-1 text-xs hover:border-teal-300">⌨</button>
          )}
          <div className="relative flex-1 overflow-hidden whitespace-nowrap text-[12px] text-teal-200/70">
            <div className="jv-ticker inline-block">
              {[...ticker, ...ticker].map((e, i) => (
                <span key={`${e.id}-${i}`} className="mr-10"><span style={{ color: C }}>{snap.agents.find((a) => a.id === e.agentId)?.name ?? e.agentId}</span> · {e.message}</span>
              ))}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
