// Conectores reales. Se activan solo si su variable de entorno está definida.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

import type {
  CalendarConnector, CallResult, CrmConnector, EnrichmentConnector, LeadSourceConnector, LlmConnector, LlmRequest,
  MessagingConnector, MetaAdsAnalysis, MetaAdsBrief, MetaAdsCampaignRequest, MetaAdsConnector, RawLead, VoiceConnector,
} from "./types";

const live = (id: string, label: string, detail: string) => ({ id, label, mode: "live" as const, detail });
const host = (url: string) => { try { return new URL(url).host; } catch { return "URL no válida"; } };

// Claude Opus 5.5: USD por millón de tokens (entrada / salida). Revisa precios vigentes.
const PRICE_IN = 4, PRICE_OUT = 20;

export class AnthropicLlm implements LlmConnector {
  constructor(
    private readonly model = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
    private readonly client: Anthropic = new Anthropic(), // ANTHROPIC_API_KEY desde el entorno
  ) {}
  status() { return live("llm", "LLM (Claude)", this.model); }

  async complete<T>(req: LlmRequest<T>) {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: req.maxTokens ?? 4000,
      system: req.system,
      messages: [{ role: "user", content: req.prompt }],
      output_config: { effort: req.effort ?? "low", format: zodOutputFormat(req.schema) },
      // Si Claude rechaza la petición por sus filtros, el servidor la reintenta con otro modelo.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    if (response.stop_reason === "refusal") throw new Error("Claude rechazó la solicitud");
    if (response.stop_reason === "max_tokens") throw new Error("Respuesta truncada (max_tokens)");
    if (response.parsed_output == null) throw new Error("Respuesta sin salida estructurada válida");
    const u = response.usage;
    const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    const output = u.output_tokens ?? 0;
    return {
      output: response.parsed_output as T,
      tokens: input + output,
      costUsd: (input * PRICE_IN + output * PRICE_OUT) / 1_000_000,
    };
  }
}

// Lo que devuelven los webhooks externos se valida: un dato basura no debe corromper el Vault.
const optStr = z.string().max(300).nullish().transform((v) => v ?? undefined);
const RawLeadSchema = z.object({
  company: z.string().min(1).max(160), sector: z.string().max(80).default("desconocido"), city: z.string().max(80).default(""),
  employees: z.coerce.number().int().min(0).max(1_000_000).optional(), website: optStr,
  email: z.string().email().nullish(), phone: z.string().max(40).nullish(), contact: optStr,
}).passthrough();
const EnrichSchema = z.object({
  contact: optStr, email: z.string().email().nullish(), phone: z.string().max(40).nullish(),
  employees: z.coerce.number().int().min(0).optional(), found: z.boolean().optional(), costUsd: z.number().min(0).optional(),
});
const SendSchema = z.object({ status: z.enum(["delivered", "bounced", "queued"]).optional(), costUsd: z.number().min(0).optional() });
const BookSchema = z.object({ booked: z.boolean().optional(), slot: z.string().nullish() });

/** POST JSON a un webhook (n8n, Make, Zapier o un endpoint propio). */
async function postJson<T>(url: string, body: unknown): Promise<T> {
  const token = process.env.WEBHOOK_TOKEN; // se lee en cada llamada (no al cargar el módulo)
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Webhook ${host(url)} respondió ${res.status}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}


export class WebhookLeadSource implements LeadSourceConnector {
  constructor(private readonly url: string) {}
  status() { return live("leads", "Fuentes de leads", `Webhook ${host(this.url)}`); }
  async fetch(source: string, max: number) {
    const r = await postJson<{ leads?: unknown[] }>(this.url, { source, max });
    const leads: RawLead[] = [];
    for (const raw of Array.isArray(r.leads) ? r.leads.slice(0, max) : []) {
      const p = RawLeadSchema.safeParse(raw);
      if (p.success) leads.push({ ...p.data, email: p.data.email ?? null, phone: p.data.phone ?? null, source });
    }
    return { leads, tokens: 0, costUsd: 0 };
  }
}

export class WebhookEnrichment implements EnrichmentConnector {
  constructor(private readonly url: string) {}
  status() { return live("enrichment", "Enriquecimiento", `Webhook ${host(this.url)}`); }
  async enrich(lead: Parameters<EnrichmentConnector["enrich"]>[0]) {
    const r = EnrichSchema.parse(await postJson(this.url, { company: lead.company, website: lead.metadata.website, city: lead.city }));
    return { found: r.found ?? Boolean(r.email || r.phone), contact: r.contact, email: r.email ?? lead.email,
      phone: r.phone ?? lead.phone, employees: r.employees ?? lead.employees, tokens: 0, costUsd: r.costUsd ?? 0 };
  }
}

/** El envío real lo hace n8n (SMTP, Resend, WhatsApp Business...). Respuestas y rebotes vuelven por webhook. */
export class WebhookMessaging implements MessagingConnector {
  constructor(private readonly channel: "email" | "whatsapp", private readonly url: string) {}
  status() { return live(this.channel, this.channel === "email" ? "Email" : "WhatsApp", `Webhook ${host(this.url)}`); }
  async send(msg: Parameters<MessagingConnector["send"]>[0]) {
    const r = SendSchema.parse(await postJson(this.url, { channel: this.channel, ...msg }));
    return { status: r.status ?? "queued", tokens: 0, costUsd: r.costUsd ?? 0 };
  }
}

/** Proveedor de voz (Vapi, Retell, Bland, Twilio...) vía webhook. El resultado llega a /api/webhooks/call. */
export class WebhookVoice implements VoiceConnector {
  constructor(private readonly url: string) {}
  status() { return live("voice", "Voz / telefonía", `Webhook ${host(this.url)}`); }
  async call(lead: Parameters<VoiceConnector["call"]>[0], script: string): Promise<CallResult> {
    await postJson(this.url, { leadId: lead.id, phone: lead.phone, contact: lead.contact, company: lead.company, script });
    return { outcome: "queued", durationSec: 0, tokens: 0, costUsd: 0 };
  }
}

export class WebhookCalendar implements CalendarConnector {
  constructor(private readonly url: string) {}
  status() { return live("calendar", "Calendario", `Webhook ${host(this.url)}`); }
  async book(lead: Parameters<CalendarConnector["book"]>[0]) {
    const r = BookSchema.parse(await postJson(this.url,
      { leadId: lead.id, email: lead.email, contact: lead.contact, company: lead.company }));
    return { booked: Boolean(r.booked), slot: r.slot ?? null, tokens: 0, costUsd: 0 };
  }
}

export class WebhookCrm implements CrmConnector {
  constructor(private readonly url: string) {}
  status() { return live("crm", "CRM / webhooks", `Webhook ${host(this.url)}`); }
  async push(event: Parameters<CrmConnector["push"]>[0], lead: Parameters<CrmConnector["push"]>[1]) {
    await postJson(this.url, { event, lead });
  }
}

/** Puente con el backend Python de la agencia (catálogo, presupuestos, políticas). */
export class AgencyBackendCrm implements CrmConnector {
  constructor(private readonly baseUrl: string, private readonly apiKey: string) {}
  status() { return live("crm", "Backend agencia (Python)", host(this.baseUrl)); }
  async push(event: Parameters<CrmConnector["push"]>[0], lead: Parameters<CrmConnector["push"]>[1]) {
    if (event !== "meeting_booked" || !lead.email) return;
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/api/leads/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": this.apiKey },
      body: JSON.stringify({
        source: `oficina-virtual:${lead.source}`, campaign: "oficina-virtual",
        leads: [{ company: lead.company, email: lead.email, sector: lead.sector, city: lead.city, phone: lead.phone,
          contact_name: lead.contact, notes: `Reunión agendada desde la oficina virtual (score ${lead.score})`,
          // entra en la etapa "reunion": el backend no lo cualifica ni le manda un primer email en frío
          stage: "reunion" }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Backend agencia respondió ${res.status}`);
  }
}

/** Meta Ads a través del backend Python (módulo modules/meta-ads-agency). Solo lee y ENCOLA campañas en pausa. */
export class AgencyMetaAds implements MetaAdsConnector {
  constructor(private readonly baseUrl: string, private readonly apiKey: string) {}
  status() { return live("metaads", "Meta Ads (módulo agencia)", host(this.baseUrl)); }

  private async call<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/api/meta-ads/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": this.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try { detail = String((JSON.parse(text) as { detail?: unknown }).detail ?? detail); } catch { /* texto plano */ }
      throw new Error(`Meta Ads (backend ${res.status}): ${detail}`);
    }
    return JSON.parse(text) as T;
  }

  analyze() { return this.call<MetaAdsAnalysis>("analyze", {}); }

  requestCampaign(brief: MetaAdsBrief) {
    return this.call<MetaAdsCampaignRequest>("campaign-request", {
      brief: { business_type: "leads", country: "ES", currency: "EUR", gross_margin: 0.6, has_history: false, ...brief },
      requested_by: "jarvis-oficina",
    });
  }
}
