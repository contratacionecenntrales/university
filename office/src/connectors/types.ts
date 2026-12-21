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
  /** Devuelve hasta `max` leads nuevos de la fuente indicada (con campaña: sus búsquedas y municipios). */
  fetch(source: string, max: number, campaign?: LeadSourceCampaign): Promise<{ leads: RawLead[] } & Usage>;
}
/** Lo que necesita un flujo de n8n genérico para buscar empresas de una campaña sin repetir. */
export interface LeadSourceCampaign {
  id: string;
  sector: string;
  queries: string[];
  places: { municipio: string; provincia: string }[];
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

// ------------------------------------------------------------------ Meta Ads (módulo del backend Python)
export interface MetaAdsDecision {
  name: string; campaign?: string | null; decision: string; spend: number;
  cpa: number | null; roas: number | null; reasons: string[]; proposed_action: string;
}
export interface MetaAdsAnalysis {
  demo: boolean;
  decision_counts: Record<string, number>;
  summary: {
    account: { account_name?: string | null; ad_account_id?: string | null; currency?: string | null };
    period: { since?: string; until?: string };
    kpis: Record<string, { value: number | null; delta?: number | null }>;
    decisions: MetaAdsDecision[];
    alerts: { level: string; text: string }[];
    spend_at_risk?: number | null;
    note: string;
  };
}
export interface MetaAdsCampaignRequest {
  queued: boolean;
  status: string; // PENDIENTE_APROBACION | BLOQUEADO | SIMULADO
  approval_id?: number;
  summary?: { campaign?: string | null; daily_budget?: number | null; currency?: string | null; ads?: string[] };
  validation?: { errors?: string[]; warnings?: string[] };
  note?: string;
  /** Si la auditoría lo bloquea: qué falta (IDs de página/formulario, copies, creatividades). */
  missing?: string[];
  next_step?: string;
}
export interface MetaAdsPlan {
  status: "LISTO" | "BLOQUEADO";
  spec?: Record<string, unknown>;
  spec_hash?: string;
  summary: { campaign?: string | null; objective?: string | null; daily_budget?: number | null; currency?: string | null; adsets?: string[]; ads?: string[]; warnings?: string[] };
  validation?: { errors?: string[]; warnings?: string[] };
  missing?: string[];
}
export interface MetaAdsCreateResult { status?: string; campaign_id?: string | null; adset_ids?: string[]; error?: string | null; next_step?: string }
export interface MetaAdsBrief {
  product: string; link: string; daily_budget: number; aov: number;
  business_type?: "leads" | "sales"; gross_margin?: number; country?: string; currency?: string;
}
/**
 * Agencia de Meta Ads: analiza, planifica y PIDE crear en pausa. No hay método para crear, activar ni
 * cambiar presupuestos: la creación real la aprueba una persona en la cola del backend y nace en PAUSED.
 */
export interface MetaAdsConnector {
  status(): ConnectorStatus;
  analyze(): Promise<MetaAdsAnalysis>;
  requestCampaign(brief: MetaAdsBrief): Promise<MetaAdsCampaignRequest>;
  /** true = modo plataforma (multiempresa): usar planCampaign + decisión crítica + createApproved. */
  readonly platformMode?: boolean;
  /** Modo plataforma: planifica y audita sin escribir; la aprobación humana vive en la bandeja de decisiones. */
  planCampaign?(brief: MetaAdsBrief): Promise<MetaAdsPlan>;
  /** Modo plataforma: crea EN PAUSA un spec aprobado por una persona. */
  createApproved?(spec: Record<string, unknown>, specHash: string, approvedBy: string): Promise<MetaAdsCreateResult>;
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
  metaAds: MetaAdsConnector;
}
