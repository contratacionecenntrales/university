import type { z } from "zod";

import type { ConnectorStatus, Lead } from "@/domain/types";

export interface Usage {
  tokens: number;
  costUsd: number;
}

// ------------------------------------------------------------------ LLM
export interface LlmRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  /** Nombre del esquema (para el mock). */
  schemaName: string;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}
export interface LlmConnector {
  status(): ConnectorStatus;
  complete<T>(req: LlmRequest<T>): Promise<{ output: T } & Usage>;
}

// ------------------------------------------------------------------ Fuentes de leads
export interface RawLead {
  company: string;
  sector: string;
  city: string;
  employees?: number;
  website?: string;
  email?: string | null;
  phone?: string | null;
  contact?: string;
  source: string;
}
export interface LeadSourceConnector {
  status(): ConnectorStatus;
  /** Devuelve hasta `max` leads nuevos de la fuente indicada. */
  fetch(source: string, max: number): Promise<{ leads: RawLead[] } & Usage>;
}

// ------------------------------------------------------------------ Enriquecimiento
export interface EnrichmentResult {
  contact?: string;
  email?: string | null;
  phone?: string | null;
  employees?: number;
  found: boolean;
}
export interface EnrichmentConnector {
  status(): ConnectorStatus;
  enrich(lead: Lead): Promise<EnrichmentResult & Usage>;
}

// ------------------------------------------------------------------ Email / mensajería
export interface OutboundMessage {
  leadId: string;
  to: string;
  subject?: string;
  body: string;
  variantId: string | null;
}
export interface SendResult extends Usage {
  status: "delivered" | "bounced" | "queued";
  /** Solo simulación: desenlace programado (respuesta, queja). En real llega por webhook. */
  simulated?: { replyInTicks?: number; spamComplaint?: boolean; unsubscribe?: boolean };
}
export interface MessagingConnector {
  status(): ConnectorStatus;
  send(msg: OutboundMessage, ctx: SimContext): Promise<SendResult>;
}

// ------------------------------------------------------------------ Voz
export type CallOutcome = "no_answer" | "interested" | "objection" | "not_interested" | "do_not_call" | "queued";
export interface CallResult extends Usage {
  outcome: CallOutcome;
  objection?: string;
  durationSec: number;
}
export interface VoiceConnector {
  status(): ConnectorStatus;
  call(lead: Lead, script: string, ctx: SimContext): Promise<CallResult>;
}

// ------------------------------------------------------------------ Calendario
export interface CalendarConnector {
  status(): ConnectorStatus;
  book(lead: Lead): Promise<{ booked: boolean; slot: string | null } & Usage>;
}

// ------------------------------------------------------------------ CRM / webhooks salientes
export interface CrmConnector {
  status(): ConnectorStatus;
  push(event: "meeting_booked" | "won" | "lost" | "unsubscribed", lead: Lead): Promise<void>;
}

/** Información que el simulador necesita para generar desenlaces realistas. */
export interface SimContext {
  rng: import("@/lib/sim").Rng;
  /** Tasa base de respuesta de la variante usada. */
  variantReplyRate: number;
  /** Calidad de la fuente del lead (1 = buena). Fuentes malas disparan rebotes. */
  sourceQuality: number;
  sectorAffinity: number;
}

export interface Connectors {
  llm: LlmConnector;
  leadSource: LeadSourceConnector;
  enrichment: EnrichmentConnector;
  email: MessagingConnector;
  whatsapp: MessagingConnector;
  voice: VoiceConnector;
  calendar: CalendarConnector;
  crm: CrmConnector;
}
