import { z } from "zod";

// Esquemas de validación de las peticiones de la API.

const Priority = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]);

export const BrainCreate = z.object({
  category: z.enum(["rule", "knowledge", "learning", "script"]),
  title: z.string().min(1).max(160),
  content: z.string().min(1).max(4000),
  priority: Priority.optional(),
  scope: z.union([z.literal("all"), z.array(z.string()).min(1)]).optional(),
  tags: z.array(z.string().max(40)).max(10).optional(),
});

export const BrainPatch = BrainCreate.partial().extend({ active: z.boolean().optional() });

export const LeadIn = z.object({
  company: z.string().min(1).max(160),
  email: z.string().email().nullish(),
  phone: z.string().max(40).nullish(),
  sector: z.string().max(80).optional(),
  city: z.string().max(80).optional(),
  contact: z.string().max(120).optional(),
  website: z.string().max(300).optional(),
  employees: z.number().int().min(0).max(1_000_000).optional(),
  /** true = vino por el lead magnet / formulario (ya pidió reunión): no se le hace outreach en frío. */
  inbound: z.boolean().optional(),
});

export const IngestBody = z.object({
  source: z.string().min(1).max(80),
  leads: z.array(LeadIn).min(1).max(500),
});

export const ExternalEvent = z.object({
  type: z.enum(["reply", "bounce", "spam", "unsubscribe", "call", "meeting", "payment", "churn"]),
  amount: z.number().min(0).max(1_000_000).optional(),
  showed: z.boolean().optional(),
  leadId: z.string().optional(),
  email: z.string().email().optional(),
  positive: z.boolean().optional(),
  outcome: z.enum(["no_answer", "interested", "objection", "not_interested", "do_not_call"]).optional(),
  objection: z.string().max(300).optional(),
  /** Texto de la respuesta del lead (lo lee el Analista de interés). */
  text: z.string().max(10_000).optional(),
  subject: z.string().max(500).optional(),
}).refine((v) => v.leadId || v.email, { message: "leadId o email obligatorio" });
