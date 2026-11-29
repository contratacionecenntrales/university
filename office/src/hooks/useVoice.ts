"use client";

// Voz de Jarvis: reconocimiento (Web Speech API), palabra de activación "Jarvis",
// síntesis en español y nivel de audio del micrófono para animar el núcleo.
import { useCallback, useEffect, useRef, useState } from "react";

interface RecResult { isFinal: boolean; 0: { transcript: string } }
interface RecEvent { resultIndex: number; results: ArrayLike<RecResult> }
interface SpeechRec {
  lang: string; interimResults: boolean; continuous: boolean;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: RecEvent) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
}
type SpeechCtor = new () => SpeechRec;

export type VoiceState = "idle" | "listening" | "awake" | "speaking";

const WAKE = /\b(jarvis|yarvis|llarvis|jarbis|harvis)\b[,.:]?\s*/i;

function getCtor(): SpeechCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function pickSpanishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("es"));
  const pref = [/es-es/i, /españa|spain/i];
  const male = /jorge|pablo|diego|enrique|alvaro|male|hombre/i;
  return voices.find((v) => pref[0]!.test(v.lang) && male.test(v.name))
    ?? voices.find((v) => pref[0]!.test(v.lang))
    ?? voices.find((v) => pref[1]!.test(v.name))
    ?? voices[0] ?? null;
}

export function useVoice(opts: { onCommand: (text: string) => void; onInterim?: (text: string) => void }) {
  const [state, setState] = useState<VoiceState>("idle");
  const [supported, setSupported] = useState({ recognition: false, synthesis: false });
  const [wakeMode, setWakeMode] = useState(false);
  const [level, setLevel] = useState(0);
  const recRef = useRef<SpeechRec | null>(null);
  const wakeRef = useRef(false);
  const awakeUntil = useRef(0);
  const speakingRef = useRef(false);
  const audio = useRef<{ ctx: AudioContext; stream: MediaStream; raf: number } | null>(null);
  const cb = useRef(opts);
  cb.current = opts;

  useEffect(() => {
    setSupported({ recognition: !!getCtor(), synthesis: typeof window !== "undefined" && "speechSynthesis" in window });
    if ("speechSynthesis" in window) window.speechSynthesis.getVoices(); // precarga de voces
  }, []);

  // ---------- nivel del micrófono (para animar el núcleo)
  const startMeter = useCallback(async () => {
    if (audio.current || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (const v of data) sum += v;
        setLevel(Math.min(1, sum / data.length / 90));
        audio.current!.raf = requestAnimationFrame(tick);
      };
      audio.current = { ctx, stream, raf: requestAnimationFrame(tick) };
    } catch { /* sin permiso de micrófono: el núcleo se anima igualmente */ }
  }, []);
  const stopMeter = useCallback(() => {
    if (!audio.current) return;
    cancelAnimationFrame(audio.current.raf);
    audio.current.stream.getTracks().forEach((t) => t.stop());
    void audio.current.ctx.close();
    audio.current = null;
    setLevel(0);
  }, []);

  // ---------- síntesis
  const speak = useCallback((text: string) => new Promise<void>((resolve) => {
    if (!("speechSynthesis" in window) || !text.trim()) return resolve();
    const synth = window.speechSynthesis;
    synth.cancel();
    // Limpieza para la voz: sin símbolos, separadores "·" como pausas y flechas leídas como "a"
    const clean = text.replace(/[«»*★⚙"]/g, "").replace(/\s*·\s*/g, ", ").replace(/→/g, " a ").replace(/\s+/g, " ");
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = "es-ES";
    const v = pickSpanishVoice();
    if (v) u.voice = v;
    u.rate = 1.02;
    u.pitch = 0.92;
    speakingRef.current = true;
    setState("speaking");
    // animación del núcleo mientras habla (la API no da amplitud real)
    let pulse = 0;
    const iv = setInterval(() => { pulse += 0.6; setLevel(0.35 + Math.abs(Math.sin(pulse)) * 0.45); }, 90);
    const done = () => {
      clearInterval(iv);
      speakingRef.current = false;
      setLevel(0);
      setState(wakeRef.current ? "listening" : "idle");
      resolve();
    };
    u.onend = done;
    u.onerror = done;
    synth.speak(u);
  }), []);

  const stopSpeaking = useCallback(() => { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); }, []);

  // ---------- reconocimiento
  const runRecognition = useCallback((mode: "push" | "wake") => {
    const Ctor = getCtor();
    if (!Ctor) return;
    recRef.current?.abort();
    const rec = new Ctor();
    rec.lang = "es-ES";
    rec.interimResults = true;
    rec.continuous = mode === "wake";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        const t = r[0].transcript.trim();
        // Mientras Jarvis habla se ignora lo que se oye (su propia voz por los altavoces), salvo que
        // empiece por "Jarvis…": entonces se le interrumpe, como a una persona.
        if (speakingRef.current) {
          if (!r.isFinal || mode !== "wake" || !new RegExp(`^\\s*${WAKE.source}`, "i").test(t)) continue;
          window.speechSynthesis?.cancel();
        }
        if (!r.isFinal) { interim += t + " "; continue; }
        if (mode === "push") { cb.current.onCommand(t); continue; }
        // modo palabra de activación
        if (WAKE.test(t)) {
          const rest = t.replace(new RegExp(`^.*?${WAKE.source}`, "i"), "").trim();
          if (rest.length > 2) cb.current.onCommand(rest);
          else { awakeUntil.current = Date.now() + 8000; setState("awake"); }
        } else if (Date.now() < awakeUntil.current) {
          awakeUntil.current = 0;
          cb.current.onCommand(t);
        }
      }
      if (interim) cb.current.onInterim?.(interim.trim());
    };
    rec.onerror = (e) => { if (e.error === "not-allowed") { wakeRef.current = false; setWakeMode(false); setState("idle"); } };
    rec.onend = () => {
      recRef.current = null;
      if (wakeRef.current) { setTimeout(() => { if (wakeRef.current && !recRef.current) runRecognition("wake"); }, 250); return; }
      if (!speakingRef.current) setState("idle");
      stopMeter();
    };
    recRef.current = rec;
    setState(mode === "wake" ? "listening" : "awake");
    void startMeter();
    try { rec.start(); } catch { /* ya iniciado */ }
  }, [startMeter, stopMeter]);

  const pushToTalk = useCallback(() => {
    if (!getCtor()) return;
    stopSpeaking();
    if (recRef.current && !wakeRef.current) { recRef.current.stop(); return; }
    if (wakeRef.current) { awakeUntil.current = Date.now() + 8000; setState("awake"); return; }
    runRecognition("push");
  }, [runRecognition, stopSpeaking]);

  const setWake = useCallback((on: boolean) => {
    wakeRef.current = on;
    setWakeMode(on);
    if (on) runRecognition("wake");
    else { recRef.current?.stop(); setState("idle"); stopMeter(); }
  }, [runRecognition, stopMeter]);

  useEffect(() => () => { wakeRef.current = false; recRef.current?.abort(); stopMeter(); stopSpeaking(); }, [stopMeter, stopSpeaking]);

  return { state, level, supported, wakeMode, setWake, pushToTalk, speak, stopSpeaking };
}
