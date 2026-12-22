// Fase 3 · Análisis de llamadas: cada llamada que registras (o que manda tu centralita por webhook con la
// transcripción) se analiza: objeciones, qué técnicas usó quien llamaba y cómo acabó. Con suficientes llamadas
// por sector, se calcula qué frases preceden a un «sí» (lift frente a la media) y el guion que funciona pasa
// al Shared Brain y a las fichas de los próximos interesados. Análisis local y explicable, sin IA obligatoria.
import { upsertByTitle } from "@/brain/shared-brain";
import type { Lead, OfficeData } from "@/domain/types";

export type CallOutcome = "won" | "visit" | "interested" | "later" | "no" | "no_answer";
export const POSITIVE: ReadonlySet<CallOutcome> = new Set(["won", "visit", "interested"]);

export interface CallAnalysis {
  /** Técnicas detectadas en lo que dijo quien llamaba (ids de TECHNIQUES). */
  techniques: string[];
  /** Objeciones que puso el cliente (ids de OBJECTIONS). */
  objections: string[];
  /** Frases literales de quien llamaba que contienen una técnica (máx. 5). */
  quotes: { technique: string; text: string }[];
  talkRatioPct: number | null;
  questions: number;
  nextStep: string | null;
}

export interface CallLog {
  id: string;
  leadId: string;
  at: string;
  by: string;
  outcome: CallOutcome;
  durationSec: number | null;
  transcript: string;
  analysis: CallAnalysis;
  sector: string;
}

/** Técnicas reconocibles en una llamada comercial (en español de España). */
export const TECHNIQUES: { id: string; label: string; re: RegExp }[] = [
  { id: "pregunta_dolor", label: "Pregunta por las llamadas que pierde", re: /(cu[aá]ntas?|qu[eé]) .{0,40}(llamadas?|clientes?) .{0,30}(pierd|perd|no cog|no atiend|no atend|se escap)/i },
  { id: "cifra_euros", label: "Pone el problema en euros", re: /\d[\d.]*\s?(€|euros)/i },
  { id: "caso_cercano", label: "Cuenta un caso de un negocio parecido", re: /(otro|otra|un|una) .{0,30}(cl[ií]nica|despacho|asesor[ií]a|taller|restaurante|negocio|cliente) .{0,40}(como (el|la) (tuy|suy)|de (la zona|aqu[ií])|ya (lo|la) usa|trabaj(a|amos) con)/i },
  { id: "prueba_garantia", label: "Ofrece prueba o garantía", re: /(prueba|probar|gratis|garant[ií]a|sin permanencia|devolvemos)/i },
  { id: "visita_concreta", label: "Propone visita con día y hora", re: /(lunes|martes|mi[eé]rcoles|jueves|viernes|ma[nñ]ana|pasado ma[nñ]ana)\b.{0,30}(a las|sobre las|\d{1,2}[:h])/i },
  { id: "pregunta_abierta", label: "Hace preguntas abiertas", re: /^(¿)?\s*(c[oó]mo|qu[eé]|cu[aá]l|por qu[eé]|cu[eé]ntame)\b.*\?/i },
  { id: "resumen_valor", label: "Resume lo que gana con sus palabras", re: /(o sea|es decir|entonces) .{0,30}(lo que (te|le) (preocupa|interesa)|(no )?perder|ganar|ahorrar)/i },
  { id: "permiso", label: "Pide permiso antes de explicar", re: /(te parece si|le parece si|me dejas que|puedo (contarte|explicarte)|tienes (dos|un par de) minutos)/i },
];

export const OBJECTIONS: { id: string; label: string; re: RegExp }[] = [
  { id: "precio", label: "Es caro", re: /(caro|precio|cu[aá]nto cuesta|presupuesto|no (me )?lo puedo pagar)/i },
  { id: "ya_tenemos", label: "Ya tenemos a alguien", re: /(ya (tenemos|tengo)|nos lo hace|recepcionista|centralita)/i },
  { id: "tiempo", label: "No tengo tiempo", re: /(no tengo tiempo|estoy (liad|ocupad)|ll[aá]mame (otro d[ií]a|m[aá]s tarde))/i },
  { id: "info", label: "Mándame información", re: /(m[aá]nda(me)?|env[ií]a(me)?) .{0,20}(info|correo|email|whatsapp|algo)/i },
  { id: "pensarlo", label: "Tengo que pensarlo", re: /(pensarlo|consultarlo|hablarlo con|mi socio|mi mujer|mi marido)/i },
  { id: "confianza", label: "No me fío de la IA", re: /(robot|m[aá]quina|no me f[ií]o|la gente quiere hablar con (una persona|alguien))/i },
];

const SELLER = /^(yo|t[uú]|comercial|vendedor|agente|labs24k|asesor)\s*:/i;
const CLIENT = /^(cliente|[eé]l|ella|lead|prospecto|c)\s*:/i;

/** Analiza una transcripción. Con hablantes marcados («Yo:» / «Cliente:») separa quién dijo qué; si no, analiza todo. */
export function analyzeCall(transcript: string): CallAnalysis {
  const lines = transcript.split(/\r?\n|(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚ¿¡])/).map((s) => s.trim()).filter(Boolean);
  const marked = lines.some((l) => SELLER.test(l)) && lines.some((l) => CLIENT.test(l));
  let who: "seller" | "client" = "seller";
  const seller: string[] = [], client: string[] = [];
  for (const l of lines) {
    if (SELLER.test(l)) who = "seller"; else if (CLIENT.test(l)) who = "client";
    const text = l.replace(SELLER, "").replace(CLIENT, "").trim();
    if (!text) continue;
    if (!marked) { seller.push(text); client.push(text); continue; }
    (who === "seller" ? seller : client).push(text);
  }
  const techniques = new Set<string>();
  const quotes: CallAnalysis["quotes"] = [];
  for (const s of seller) for (const t of TECHNIQUES) if (t.re.test(s)) {
    if (!techniques.has(t.id) && quotes.length < 5) quotes.push({ technique: t.id, text: s.slice(0, 200) });
    techniques.add(t.id);
  }
  const objections = new Set<string>();
  for (const s of client) for (const o of OBJECTIONS) if (o.re.test(s)) objections.add(o.id);
  const words = (xs: string[]) => xs.join(" ").split(/\s+/).filter(Boolean).length;
  const nextStep = [...seller, ...client].reverse().find((s) => /(quedamos|nos vemos|te (llamo|mando|env[ií]o)|el (lunes|martes|mi[eé]rcoles|jueves|viernes))/i.test(s)) ?? null;
  return {
    techniques: [...techniques], objections: [...objections], quotes,
    talkRatioPct: marked ? Math.round((words(seller) / Math.max(1, words(seller) + words(client))) * 100) : null,
    questions: seller.filter((s) => s.includes("?")).length,
    nextStep: nextStep ? nextStep.slice(0, 200) : null,
  };
}

export interface SectorInsight {
  sector: string;
  calls: number;
  positiveRate: number;
  /** Técnicas ordenadas por lift (tasa de «sí» con la técnica / tasa media). */
  techniques: { id: string; label: string; uses: number; yesRate: number; lift: number; example: string | null }[];
  objections: { id: string; label: string; count: number; overcomePct: number }[];
  avgTalkRatioPct: number | null;
}

export const MIN_CALLS = 5;

/** Frases (técnicas) que preceden a un «sí», por sector. */
export function callInsights(d: Readonly<OfficeData>): SectorInsight[] {
  const by = new Map<string, CallLog[]>();
  for (const c of d.calls ?? []) {
    if (c.outcome === "no_answer") continue;
    by.set(c.sector, [...(by.get(c.sector) ?? []), c]);
  }
  const out: SectorInsight[] = [];
  for (const [sector, calls] of by) {
    const yes = calls.filter((c) => POSITIVE.has(c.outcome)).length;
    const base = yes / calls.length;
    const techniques = TECHNIQUES.map((t) => {
      const w = calls.filter((c) => c.analysis.techniques.includes(t.id));
      const y = w.filter((c) => POSITIVE.has(c.outcome));
      const yesRate = w.length ? y.length / w.length : 0;
      const ex = y.flatMap((c) => c.analysis.quotes).find((q) => q.technique === t.id)?.text ?? null;
      return { id: t.id, label: t.label, uses: w.length, yesRate, lift: base > 0 ? yesRate / base : 0, example: ex };
    }).filter((t) => t.uses > 0).sort((a, b) => b.lift - a.lift || b.uses - a.uses);
    const objections = OBJECTIONS.map((o) => {
      const w = calls.filter((c) => c.analysis.objections.includes(o.id));
      return { id: o.id, label: o.label, count: w.length, overcomePct: w.length ? Math.round((w.filter((c) => POSITIVE.has(c.outcome)).length / w.length) * 100) : 0 };
    }).filter((o) => o.count > 0).sort((a, b) => b.count - a.count);
    const ratios = calls.map((c) => c.analysis.talkRatioPct).filter((x): x is number => x !== null);
    out.push({ sector, calls: calls.length, positiveRate: base, techniques, objections,
      avgTalkRatioPct: ratios.length ? Math.round(ratios.reduce((a, b) => a + b, 0) / ratios.length) : null });
  }
  return out.sort((a, b) => b.calls - a.calls);
}

/** Lo que funciona en un sector (técnicas con lift ≥ 1,2 y al menos 3 usos), para el guion. */
export function provenTechniques(d: Readonly<OfficeData>, sector: string): SectorInsight["techniques"] {
  const s = callInsights(d).find((x) => x.sector === sector);
  if (!s || s.calls < MIN_CALLS) return [];
  return s.techniques.filter((t) => t.uses >= 3 && t.lift >= 1.2).slice(0, 3);
}

let seq = 0;

/** Registra y analiza una llamada; actualiza el guion del sector en el Shared Brain cuando hay datos. */
export function recordCall(d: OfficeData, lead: Lead, input: { outcome: CallOutcome; transcript: string; durationSec?: number | null; by: string; now: string }): CallLog {
  const log: CallLog = {
    id: `call_${Date.now().toString(36)}${(seq++).toString(36)}`, leadId: lead.id, at: input.now, by: input.by, outcome: input.outcome,
    durationSec: input.durationSec ?? null, transcript: input.transcript.slice(0, 20_000), analysis: analyzeCall(input.transcript), sector: lead.sector,
  };
  d.calls = [...(d.calls ?? []), log].slice(-2000);
  const s = callInsights(d).find((x) => x.sector === lead.sector);
  const proven = provenTechniques(d, lead.sector);
  if (s && proven.length) {
    const lines = proven.map((t) => `• ${t.label} (${Math.round(t.yesRate * 100)} % de «sí» frente a ${Math.round(s.positiveRate * 100)} % de media, ${t.uses} llamadas)${t.example ? `: «${t.example}»` : ""}`);
    const obj = s.objections.slice(0, 3).map((o) => `${o.label} (${o.count}, superada el ${o.overcomePct} %)`).join("; ");
    upsertByTitle(d, {
      category: "learning", priority: 4, title: `Guion que funciona: ${lead.sector}`, tags: ["llamadas", lead.sector],
      content: `Sacado de ${s.calls} llamadas reales de ${lead.sector}. Lo que precede a un sí:\n${lines.join("\n")}${obj ? `\nObjeciones más comunes: ${obj}.` : ""}${s.avgTalkRatioPct !== null && s.avgTalkRatioPct > 60 ? `\nOjo: hablas el ${s.avgTalkRatioPct} % del tiempo; pregunta más y escucha.` : ""}`,
      scope: ["caller", "closer", "handoff"],
    }, "director", input.now);
  }
  return log;
}
