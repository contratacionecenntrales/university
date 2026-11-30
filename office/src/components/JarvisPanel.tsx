"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { JarvisMessage, JarvisProposal } from "@/domain/types";
import { api, type LiveSnapshot } from "@/hooks/useOffice";

import { Button, Chip, inputCls, RISK_LABEL, RISK_STYLE } from "./ui";

const SUGGESTIONS = ["¿Cómo vamos?", "¿Qué decisiones hay?", "Aprueba las de bajo riesgo", "Lanza 50 ciclos", "¿Cómo va el test A/B?"];

// Web Speech API (Chrome/Edge/Safari). Tipado mínimo: no está en lib.dom de TypeScript.
interface SpeechRec { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null }
type SpeechCtor = new () => SpeechRec;

function speak(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[«»*★]/g, ""));
  u.lang = "es-ES";
  const voice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith("es"));
  if (voice) u.voice = voice;
  u.rate = 1.05;
  window.speechSynthesis.speak(u);
}

function ProposalCard({ p, onDone }: { p: JarvisProposal; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const decide = async (approve: boolean) => {
    setBusy(true);
    try { await api(`/api/jarvis/proposals/${p.id}`, "POST", { approve }); onDone(); }
    catch (e) { alert((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-xl border border-needs/40 bg-needs/10 p-3 text-sm" data-proposal={p.id}>
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="font-semibold text-needs">Pendiente de tu confirmación</span>
        <Chip className={RISK_STYLE[p.risk]}>{RISK_LABEL[p.risk]}</Chip>
      </div>
      <p className="mt-1 font-medium">{p.title}</p>
      {p.detail && <p className="mt-1 line-clamp-3 whitespace-pre-line text-xs text-muted">{p.detail}</p>}
      <div className="mt-2 flex gap-2">
        <Button variant={p.risk === "critical" ? "danger" : "ok"} disabled={busy} onClick={() => decide(true)} className="px-2.5 py-1 text-xs">Confirmar</Button>
        <Button disabled={busy} onClick={() => decide(false)} className="px-2.5 py-1 text-xs">Cancelar</Button>
      </div>
    </div>
  );
}

export function JarvisPanel({ snap }: { snap: LiveSnapshot }) {
  const [text, setText] = useState("");
  const [thinking, setThinking] = useState<string | null>(null);
  const [briefing, setBriefing] = useState<string>("");
  const [voiceOut, setVoiceOut] = useState(false);
  const [listening, setListening] = useState(false);
  const [alerts, setAlerts] = useState<{ id: string; text: string; at: number }[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<SpeechRec | null>(null);
  const seenEvents = useRef<Set<string> | null>(null);
  const lastSpoken = useRef<string | null>(null);

  const messages: JarvisMessage[] = snap.jarvis.messages;
  const proposals = snap.jarvis.proposals;
  const [speechSupported, setSpeechSupported] = useState(false);
  useEffect(() => { setSpeechSupported("SpeechRecognition" in window || "webkitSpeechRecognition" in window); }, []);

  const loadBriefing = useCallback(async () => {
    try { setBriefing((await api<{ briefing: string }>("/api/jarvis")).briefing); } catch { /* sin conexión */ }
  }, []);
  useEffect(() => { void loadBriefing(); }, [loadBriefing]);
  useEffect(() => { try { setVoiceOut(localStorage.getItem("jarvis-voice") === "1"); } catch { /* sin almacenamiento */ } }, []);

  // Avisos proactivos: anomalías y decisiones de riesgo alto que aparecen mientras miras
  useEffect(() => {
    const important = snap.recentEvents.filter((e) => e.type === "anomaly" || (e.type === "decision_created" && ["high", "critical"].includes(String(e.payload?.risk))));
    if (!seenEvents.current) { seenEvents.current = new Set(important.map((e) => e.id)); return; }
    const fresh = important.filter((e) => !seenEvents.current!.has(e.id));
    if (!fresh.length) return;
    fresh.forEach((e) => seenEvents.current!.add(e.id));
    const items = fresh.map((e) => ({ id: e.id, text: e.type === "anomaly" ? `Aviso: ${e.message}` : `Necesito tu criterio: ${e.message.replace(/^Decisión: /, "")}`, at: Date.now() }));
    setAlerts((a) => [...a, ...items].slice(-4));
    if (voiceOut) speak(items.map((i) => i.text).join(". "));
  }, [snap.recentEvents, voiceOut]);

  // Desplazar al final y leer en voz alta la última respuesta
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
    const last = messages.at(-1);
    if (last?.role === "jarvis" && last.id !== lastSpoken.current) {
      if (lastSpoken.current !== null && voiceOut) speak(last.text);
      lastSpoken.current = last.id;
    }
  }, [messages, voiceOut, thinking, alerts]);

  const send = async (msg: string) => {
    const m = msg.trim();
    if (!m || thinking) return;
    setText("");
    setThinking(m);
    try { await api("/api/jarvis", "POST", { message: m }); void loadBriefing(); }
    catch (e) { alert((e as Error).message); }
    finally { setThinking(null); }
  };

  const toggleMic = () => {
    if (listening) { recRef.current?.stop(); return; }
    const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = "es-ES";
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) finalText += r[0]!.transcript; else interim += r[0]!.transcript;
      }
      setText(finalText + interim);
    };
    rec.onend = () => { setListening(false); if (finalText.trim()) void send(finalText); };
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const toggleVoice = () => {
    const v = !voiceOut;
    setVoiceOut(v);
    try { localStorage.setItem("jarvis-voice", v ? "1" : "0"); } catch { /* sin almacenamiento */ }
    if (v) speak("Voz activada.");
    else if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  };

  const propById = new Map(proposals.map((p) => [p.id, p]));
  const shownInline = new Set(messages.flatMap((m) => m.proposalIds ?? []));
  const orphanProposals = proposals.filter((p) => !shownInline.has(p.id));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className={`relative grid size-8 place-items-center rounded-full bg-learning/20 text-sm font-bold text-learning ${thinking ? "animate-pulse" : ""}`} aria-hidden>
            J<span className="absolute inset-0 rounded-full ring-2 ring-learning/40" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-wide">JARVIS</div>
            <div className="text-[11px] text-muted">{snap.jarvis.mode === "live" ? "Claude · modo real" : snap.mode === "live" ? "intérprete local · conecta la IA para conversar con Claude" : "simulación · intérprete local"}</div>
          </div>
        </div>
        <div className="flex gap-1">
          <Button variant={voiceOut ? "primary" : "ghost"} onClick={toggleVoice} title={voiceOut ? "Silenciar a Jarvis" : "Que Jarvis hable"} className="px-2 py-1 text-xs">{voiceOut ? "🔊" : "🔈"}</Button>
          <Button variant="ghost" onClick={loadBriefing} title="Actualizar briefing" className="px-2 py-1 text-xs">↻</Button>
        </div>
      </div>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-[13px]" aria-live="polite">
        {briefing && (
          <div className="rounded-xl border border-learning/30 bg-learning/10 p-3">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-learning">Briefing</div>
            <p className="leading-relaxed">{briefing}</p>
          </div>
        )}
        {messages.length === 0 && !thinking && (
          <p className="text-muted">Pregúntame lo que quieras sobre la oficina o dame una orden. Lo arriesgado te lo propongo para que lo confirmes.</p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : ""}>
            <div className={`max-w-[92%] rounded-2xl border border-line px-3 py-2 ${m.role === "user" ? "bg-accent/15" : "bg-panel-2"}`}>
              <p className="whitespace-pre-wrap leading-relaxed">{m.text}</p>
              {!!m.actions?.length && (
                <div className="mt-1.5 flex flex-wrap gap-1">{m.actions.map((a, i) => <Chip key={i} className="text-working">⚙ {a.summary}</Chip>)}</div>
              )}
              {m.proposalIds?.map((id) => propById.get(id)).filter(Boolean).map((p) => (
                <div key={p!.id} className="mt-2"><ProposalCard p={p!} onDone={loadBriefing} /></div>
              ))}
            </div>
          </div>
        ))}
        {orphanProposals.map((p) => <ProposalCard key={p.id} p={p} onDone={loadBriefing} />)}
        {thinking && (
          <>
            <div className="flex justify-end"><div className="max-w-[92%] rounded-2xl border border-line bg-accent/15 px-3 py-2">{thinking}</div></div>
            <div className="text-muted">Jarvis está pensando…</div>
          </>
        )}
        {alerts.map((a) => (
          <div key={a.id} className="rounded-xl border border-paused/40 bg-paused/10 px-3 py-2 text-paused" role="status">🔔 {a.text}</div>
        ))}
      </div>

      <div className="border-t border-line p-3">
        <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
          {SUGGESTIONS.map((s) => (
            <button key={s} onClick={() => send(s)} disabled={!!thinking}
              className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11px] text-muted hover:border-accent hover:text-fg disabled:opacity-50">{s}</button>
          ))}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? "Te escucho…" : "Habla con Jarvis…"}
            aria-label="Mensaje para Jarvis" className={inputCls} disabled={!!thinking} />
          {speechSupported && (
            <Button variant={listening ? "danger" : "default"} onClick={toggleMic} title={listening ? "Dejar de escuchar" : "Dictar por voz"} className="px-2.5">🎙</Button>
          )}
          <Button type="submit" variant="primary" disabled={!!thinking || !text.trim()}>Enviar</Button>
        </form>
      </div>
    </div>
  );
}
