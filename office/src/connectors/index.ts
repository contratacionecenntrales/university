import type { ConnectorStatus } from "@/domain/types";

import {
  AgencyBackendCrm, AgencyMetaAds, AnthropicLlm, WebhookCalendar, WebhookCrm, WebhookEnrichment, WebhookLeadSource, WebhookMessaging,
  WebhookVoice,
} from "./live";
import { MockCalendar, MockCrm, MockEnrichment, MockLeadSource, MockLlm, MockMessaging, MockMetaAds, MockVoice } from "./mock";
import Anthropic from "@anthropic-ai/sdk";

import { Disconnected } from "./disconnected";
import type { Connectors } from "./types";

/**
 * OFFICE_MODE=simulation (por defecto) -> todo simulado, sin coste.
 * OFFICE_MODE=live -> cada conector es real si su variable está definida; si no, sigue simulado.
 */
export function officeMode(): "simulation" | "live" {
  return process.env.OFFICE_MODE === "live" ? "live" : "simulation";
}

export function buildConnectors(): Connectors {
  const isLive = officeMode() === "live";
  const env = (k: string) => (isLive ? process.env[k] : undefined);
  const agencyUrl = env("AGENCY_API_URL");
  return {
    llm: isLive && process.env.ANTHROPIC_API_KEY && process.env.LLM_MODE !== "mock" ? new AnthropicLlm() : new MockLlm(),
    leadSource: env("LEADS_WEBHOOK_URL") ? new WebhookLeadSource(env("LEADS_WEBHOOK_URL")!) : new MockLeadSource(),
    enrichment: env("ENRICH_WEBHOOK_URL") ? new WebhookEnrichment(env("ENRICH_WEBHOOK_URL")!) : new MockEnrichment(),
    email: env("EMAIL_WEBHOOK_URL") ? new WebhookMessaging("email", env("EMAIL_WEBHOOK_URL")!) : new MockMessaging("email"),
    whatsapp: env("WHATSAPP_WEBHOOK_URL") ? new WebhookMessaging("whatsapp", env("WHATSAPP_WEBHOOK_URL")!) : new MockMessaging("whatsapp"),
    voice: env("VOICE_WEBHOOK_URL") ? new WebhookVoice(env("VOICE_WEBHOOK_URL")!) : new MockVoice(),
    calendar: env("CALENDAR_WEBHOOK_URL") ? new WebhookCalendar(env("CALENDAR_WEBHOOK_URL")!) : new MockCalendar(),
    crm: agencyUrl && process.env.AGENCY_API_KEY ? new AgencyBackendCrm(agencyUrl, process.env.AGENCY_API_KEY)
      : env("CRM_WEBHOOK_URL") ? new WebhookCrm(env("CRM_WEBHOOK_URL")!) : new MockCrm(),
    metaAds: agencyUrl && process.env.AGENCY_API_KEY ? new AgencyMetaAds(agencyUrl, process.env.AGENCY_API_KEY) : new MockMetaAds(),
  };
}

/** Credenciales de conexión de un espacio de trabajo (se guardan cifradas en la plataforma). */
export interface WorkspaceCredentials {
  anthropicApiKey?: string;
  leadsWebhookUrl?: string;
  enrichWebhookUrl?: string;
  emailWebhookUrl?: string;
  whatsappWebhookUrl?: string;
  voiceWebhookUrl?: string;
  calendarWebhookUrl?: string;
  crmWebhookUrl?: string;
  /** Token que se envía como Authorization: Bearer a los webhooks salientes de este espacio. */
  outboundToken?: string;
  /** Meta Ads: servicio de la agencia (Python) + cuenta y token de Meta de la empresa. */
  metaAdsServiceUrl?: string;
  metaAdsServiceKey?: string;
  metaAccessToken?: string;
  metaAccount?: Record<string, unknown>;
}

export const CONNECTOR_LABELS = {
  llm: "IA (Claude)", leads: "Fuentes de leads", enrichment: "Enriquecimiento", email: "Email", whatsapp: "WhatsApp",
  voice: "Voz / telefonía", calendar: "Calendario", crm: "CRM", metaads: "Meta Ads",
} as const;

/**
 * Conectores de un espacio de trabajo.
 * - demo: todo simulado (para enseñar el producto en ventas), sin coste.
 * - live: cada canal es real si la empresa lo configuró; si no, queda "sin conectar" (nunca se simula).
 *   La IA usa la clave de la empresa o, si el plan la incluye, la de la plataforma (PLATFORM_ANTHROPIC_API_KEY).
 */
export function buildWorkspaceConnectors(kind: "demo" | "live", c: WorkspaceCredentials = {}, opts: { platformAi?: boolean } = {}): Connectors {
  if (kind === "demo") {
    return {
      llm: new MockLlm(), leadSource: new MockLeadSource(), enrichment: new MockEnrichment(), email: new MockMessaging("email"),
      whatsapp: new MockMessaging("whatsapp"), voice: new MockVoice(), calendar: new MockCalendar(), crm: new MockCrm(), metaAds: new MockMetaAds(),
    };
  }
  const L = CONNECTOR_LABELS;
  const t = c.outboundToken;
  const aiKey = c.anthropicApiKey || (opts.platformAi !== false ? process.env.PLATFORM_ANTHROPIC_API_KEY : undefined);
  return {
    llm: aiKey ? new AnthropicLlm(undefined, new Anthropic({ apiKey: aiKey }), c.anthropicApiKey ? "IA (Claude, clave propia)" : "IA (Claude, incluida)")
      : new Disconnected("llm", L.llm),
    leadSource: c.leadsWebhookUrl ? new WebhookLeadSource(c.leadsWebhookUrl, t) : new Disconnected("leads", L.leads),
    enrichment: c.enrichWebhookUrl ? new WebhookEnrichment(c.enrichWebhookUrl, t) : new Disconnected("enrichment", L.enrichment),
    email: c.emailWebhookUrl ? new WebhookMessaging("email", c.emailWebhookUrl, t) : new Disconnected("email", L.email),
    whatsapp: c.whatsappWebhookUrl ? new WebhookMessaging("whatsapp", c.whatsappWebhookUrl, t) : new Disconnected("whatsapp", L.whatsapp),
    voice: c.voiceWebhookUrl ? new WebhookVoice(c.voiceWebhookUrl, t) : new Disconnected("voice", L.voice),
    calendar: c.calendarWebhookUrl ? new WebhookCalendar(c.calendarWebhookUrl, t) : new Disconnected("calendar", L.calendar),
    crm: c.crmWebhookUrl ? new WebhookCrm(c.crmWebhookUrl, t) : new Disconnected("crm", L.crm),
    metaAds: (() => {
      // Servicio de Meta Ads: el de la plataforma (META_ADS_SERVICE_URL/KEY) o uno propio de la empresa
      const url = c.metaAdsServiceUrl || process.env.META_ADS_SERVICE_URL;
      const key = c.metaAdsServiceKey || process.env.META_ADS_SERVICE_KEY;
      return url && key && c.metaAccessToken && c.metaAccount
        ? new AgencyMetaAds(url, key, { token: c.metaAccessToken, account: c.metaAccount })
        : new Disconnected("metaads", L.metaads);
    })(),
  };
}

export function connectorStatuses(c: Connectors): ConnectorStatus[] {
  return [c.llm, c.leadSource, c.enrichment, c.email, c.whatsapp, c.voice, c.calendar, c.crm, c.metaAds].map((x) => x.status());
}

export type { Connectors } from "./types";
