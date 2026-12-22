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

/** Formulario público de auditoría gratuita. `hp` es un campo trampa invisible: si llega relleno, es un bot. */
export const InboundFormBody = z.object({
  company: z.string().trim().min(2).max(160),
  contact: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(200).optional().or(z.literal("")),
  phone: z.string().trim().max(40).regex(/^[+\d][\d\s().-]{5,}$/, "Teléfono no válido").optional().or(z.literal("")),
  sector: z.string().max(80).optional(),
  city: z.string().max(80).optional(),
  website: z.string().max(300).optional(),
  message: z.string().max(2000).optional(),
  page: z.string().max(200).optional(),
  ref: z.string().regex(/^[a-z0-9]{6,16}$/).optional().or(z.literal("")),
  lostEur: z.number().min(0).max(100_000_000).optional(),
  /** Debe marcarse: es la base legal para contactarle. */
  consent: z.literal(true, { error: "Acepta que te contactemos para enviarte la auditoría" }),
  hp: z.string().max(0).optional(),
  /** Milisegundos desde que se abrió el formulario (los bots lo envían al instante). */
  elapsedMs: z.number().int().min(0).optional(),
}).strict().refine((f) => !!f.email || !!f.phone, { message: "Indica un email o un teléfono" });
export type InboundFormBodyT = z.infer<typeof InboundFormBody>;
/** Lo que recibe el motor: el formulario validado más el texto de consentimiento mostrado. */
export type InboundForm = Omit<InboundFormBodyT, "consent" | "hp" | "elapsedMs" | "email" | "phone" | "ref"> & {
  email?: string | null; phone?: string | null; ref?: string | null; consentText: string;
};

export const ExternalEvent = z.object({
  type: z.enum(["reply", "bounce", "spam", "unsubscribe", "call", "meeting", "payment", "churn", "signal"]),
  /** Señal de un cliente (type "signal"): uso (% de lo previsto), NPS (0-10), pago fallido, incidencia o acceso. */
  signal: z.enum(["usage", "nps", "payment_failed", "ticket", "login"]).optional(),
  value: z.number().min(0).max(1000).optional(),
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
