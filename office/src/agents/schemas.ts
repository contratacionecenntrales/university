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
