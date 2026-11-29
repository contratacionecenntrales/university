// Conectores reales. Se activan solo si su variable de entorno está definida.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import type {
  CalendarConnector, CallResult, CrmConnector, EnrichmentConnector, LeadSourceConnector, LlmConnector, LlmRequest,
  MessagingConnector, RawLead, VoiceConnector,
} from "./types";

const live = (id: string, label: string, detail: string) => ({ id, label, mode: "live" as const, detail });
const host = (url: string) => { try { return new URL(url).host; } catch { return "URL no válida"; } };

// Claude Opus 5.5: USD por millón de tokens (entrada / salida). Revisa precios vigentes.
const PRICE_IN = 4, PRICE_OUT = 20;

export class AnthropicLlm implements LlmConnector {
  private readonly client = new Anthropic(); // ANTHROPIC_API_KEY desde el entorno
  constructor(private readonly model = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5") {}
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

/** POST JSON a un webhook (n8n, Make, Zapier o un endpoint propio). */
async function postJson<T>(url: string, body: unknown, token?: string): Promise<T> {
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

const TOKEN = process.env.WEBHOOK_TOKEN;

export class WebhookLeadSource implements LeadSourceConnector {
  constructor(private readonly url: string) {}
  status() { return live("leads", "Fuentes de leads", `Webhook ${host(this.url)}`); }
  async fetch(source: string, max: number) {
    const r = await postJson<{ leads?: RawLead[] }>(this.url, { source, max }, TOKEN);
    return { leads: (r.leads ?? []).slice(0, max), tokens: 0, costUsd: 0 };
  }
}

export class WebhookEnrichment implements EnrichmentConnector {
  constructor(private readonly url: string) {}
  status() { return live("enrichment", "Enriquecimiento", `Webhook ${host(this.url)}`); }
  async enrich(lead: Parameters<EnrichmentConnector["enrich"]>[0]) {
    const r = await postJson<{ contact?: string; email?: string; phone?: string; employees?: number; found?: boolean; costUsd?: number }>(
      this.url, { company: lead.company, website: lead.metadata.website, city: lead.city }, TOKEN);
    return { found: r.found ?? Boolean(r.email || r.phone), contact: r.contact, email: r.email ?? lead.email,
      phone: r.phone ?? lead.phone, employees: r.employees ?? lead.employees, tokens: 0, costUsd: r.costUsd ?? 0 };
  }
}

/** El envío real lo hace n8n (SMTP, Resend, WhatsApp Business...). Respuestas y rebotes vuelven por webhook. */
export class WebhookMessaging implements MessagingConnector {
  constructor(private readonly channel: "email" | "whatsapp", private readonly url: string) {}
  status() { return live(this.channel, this.channel === "email" ? "Email" : "WhatsApp", `Webhook ${host(this.url)}`); }
  async send(msg: Parameters<MessagingConnector["send"]>[0]) {
    const r = await postJson<{ status?: "delivered" | "bounced" | "queued"; costUsd?: number }>(
      this.url, { channel: this.channel, ...msg }, TOKEN);
    return { status: r.status ?? "queued", tokens: 0, costUsd: r.costUsd ?? 0 };
  }
}

/** Proveedor de voz (Vapi, Retell, Bland, Twilio...) vía webhook. El resultado llega a /api/webhooks/call. */
export class WebhookVoice implements VoiceConnector {
  constructor(private readonly url: string) {}
  status() { return live("voice", "Voz / telefonía", `Webhook ${host(this.url)}`); }
  async call(lead: Parameters<VoiceConnector["call"]>[0], script: string): Promise<CallResult> {
    await postJson(this.url, { leadId: lead.id, phone: lead.phone, contact: lead.contact, company: lead.company, script }, TOKEN);
    return { outcome: "queued", durationSec: 0, tokens: 0, costUsd: 0 };
  }
}

export class WebhookCalendar implements CalendarConnector {
  constructor(private readonly url: string) {}
  status() { return live("calendar", "Calendario", `Webhook ${host(this.url)}`); }
  async book(lead: Parameters<CalendarConnector["book"]>[0]) {
    const r = await postJson<{ booked?: boolean; slot?: string }>(this.url,
      { leadId: lead.id, email: lead.email, contact: lead.contact, company: lead.company }, TOKEN);
    return { booked: Boolean(r.booked), slot: r.slot ?? null, tokens: 0, costUsd: 0 };
  }
}

export class WebhookCrm implements CrmConnector {
  constructor(private readonly url: string) {}
  status() { return live("crm", "CRM / webhooks", `Webhook ${host(this.url)}`); }
  async push(event: Parameters<CrmConnector["push"]>[0], lead: Parameters<CrmConnector["push"]>[1]) {
    await postJson(this.url, { event, lead }, TOKEN);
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
          contact_name: lead.contact, notes: `Reunión agendada desde la oficina virtual (score ${lead.score})` }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Backend agencia respondió ${res.status}`);
  }
}
