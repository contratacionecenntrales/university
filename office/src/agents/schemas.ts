import { z } from "zod";

// Salidas estructuradas que pedimos al LLM (validadas con Zod).

export const VariantDraft = z.object({
  subject: z.string().describe("Asunto, máximo 8 palabras"),
  body: z.string().describe("Cuerpo con marcadores {{contacto}}, {{empresa}}, {{sector}}, {{ciudad}}; sin firma ni enlace de baja"),
  angle: z.string().describe("Ángulo comercial en 2-4 palabras"),
});
export type VariantDraft = z.infer<typeof VariantDraft>;

export const AgentReply = z.object({ answer: z.string() });
export type AgentReply = z.infer<typeof AgentReply>;

export const DirectorSummary = z.object({
  headline: z.string(),
  summary: z.string(),
  learnings: z.array(z.string()).describe("Aprendizajes concretos y medibles (0-3)"),
});
export type DirectorSummary = z.infer<typeof DirectorSummary>;

export const ObjectionResponse = z.object({
  response: z.string().describe("Respuesta breve, honesta y sin presión"),
  newScriptTitle: z.string().describe("Título corto del script para guardarlo en el Shared Brain"),
});
export type ObjectionResponse = z.infer<typeof ObjectionResponse>;

export const LeadHook = z.object({
  hook: z.string().describe("1-2 frases de apertura sobre un problema concreto de su negocio; sin inventar datos"),
});
export type LeadHook = z.infer<typeof LeadHook>;

export const IntentClassification = z.object({
  category: z.enum(["listo", "pregunta", "mas_adelante", "no_interesado", "baja", "fuera_oficina"]),
  reason: z.string().describe("Motivo en una frase"),
  signals: z.array(z.string()).describe("Frases o señales de la respuesta que lo justifican (0-4)"),
  bestTime: z.string().nullable().describe("Mejor momento para llamar si lo dice; si no, null"),
  phone: z.string().nullable().describe("Teléfono si lo da en la respuesta; si no, null"),
});
export type IntentClassification = z.infer<typeof IntentClassification>;

export const ReplyAnswer = z.object({
  subject: z.string(),
  body: z.string().describe("Respuesta breve a su pregunta y propuesta de visita o llamada; sin firma"),
});
export type ReplyAnswer = z.infer<typeof ReplyAnswer>;

export const VisitBriefOut = z.object({
  summary: z.string(),
  whyNow: z.string(),
  hook: z.string(),
  proposal: z.string(),
  callScript: z.array(z.string()).describe("3-5 pasos para la llamada"),
  likelyObjections: z.array(z.object({ q: z.string(), a: z.string() })).describe("2-3 objeciones probables con respuesta"),
  bestTime: z.string().nullable(),
});
export type VisitBriefOut = z.infer<typeof VisitBriefOut>;
