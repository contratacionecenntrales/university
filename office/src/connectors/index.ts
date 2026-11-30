import type { ConnectorStatus } from "@/domain/types";

import {
  AgencyBackendCrm, AgencyMetaAds, AnthropicLlm, WebhookCalendar, WebhookCrm, WebhookEnrichment, WebhookLeadSource, WebhookMessaging,
  WebhookVoice,
} from "./live";
import { MockCalendar, MockCrm, MockEnrichment, MockLeadSource, MockLlm, MockMessaging, MockMetaAds, MockVoice } from "./mock";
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

export function connectorStatuses(c: Connectors): ConnectorStatus[] {
  return [c.llm, c.leadSource, c.enrichment, c.email, c.whatsapp, c.voice, c.calendar, c.crm, c.metaAds].map((x) => x.status());
}

export type { Connectors } from "./types";
