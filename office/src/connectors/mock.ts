// Conectores simulados: sin coste ni red, con desenlaces probabilísticos realistas.
import { createRng, fakeCompany, fakeContact, fakePhone } from "@/lib/sim";

import metaAdsDemo from "./meta-ads-demo.json";
import type {
  CalendarConnector, CallResult, CrmConnector, EnrichmentConnector, LeadSourceConnector, LlmConnector,
  LlmRequest, MessagingConnector, MetaAdsAnalysis, MetaAdsBrief, MetaAdsCampaignRequest, MetaAdsConnector, VoiceConnector,
} from "./types";

const rng = createRng(42);
const mock = (id: string, label: string, detail = "Simulación (sin coste)") =>
  ({ id, label, mode: "mock" as const, detail });

/** Respuestas simuladas por nombre de esquema. */
export class MockLlm implements LlmConnector {
  status() { return mock("llm", "LLM (Claude)"); }
  async complete<T>(req: LlmRequest<T>) {
    const tokens = Math.round((req.system.length + req.prompt.length) / 4) + 120;
    const out = (() => {
      switch (req.schemaName) {
        case "VariantDraft":
          return {
            subject: /campaña/.test(req.prompt)
              ? rng.pick(["Una idea para {{empresa}}", "Pregunta rápida sobre {{empresa}}", "{{empresa}}: llamadas que se pierden", "Para {{empresa}}, en {{ciudad}}"])
              : rng.pick(["¿Cuántas llamadas pierden fuera de horario?", "Una idea para su agenda", "15 minutos para ahorrar horas"]),
            body: "Buenos días {{contacto}},\n\nAyudamos a negocios de {{sector}} en {{ciudad}} a no perder llamadas ni citas fuera de horario con un asistente de IA.\n\n¿Le encaja una llamada de 15 minutos esta semana?",
            angle: rng.pick(["llamadas perdidas", "ahorro de tiempo", "caso de éxito del sector"]),
          };
        case "AgentReply":
          return { answer: "Entendido (modo simulación). Aplicaré la instrucción en mis próximas tareas y respetaré las reglas del Shared Brain." };
        case "DirectorSummary":
          return { headline: "Ciclo de dirección completado", summary: "Embudo estable. Revisar experimentos con muestra suficiente.", learnings: [] };
        case "ObjectionResponse":
          return { response: "Entiendo. Le propongo empezar por una auditoría breve sin compromiso y valorar después.", newScriptTitle: "Objeción nueva" };
        case "LeadHook":
          return { hook: "En temporada alta, muchas llamadas llegan justo cuando no hay nadie libre para cogerlas." };
        case "IntentClassification":
          return /llam|visita|cuándo|cuando|interes|precio|sí|si,/i.test(req.prompt)
            ? { category: "listo", reason: "Pide que le llamen", signals: ["llámeme"], bestTime: null, phone: null }
            : { category: "no_interesado", reason: "No le interesa", signals: [], bestTime: null, phone: null };
        case "ReplyAnswer":
          return { subject: "Re: su pregunta", body: "Gracias por responder. Se lo enseño en 20 minutos en su negocio; ¿le viene bien esta semana?" };
        case "VisitBriefOut":
          return { summary: "Interesado en una visita.", whyNow: "Pierde llamadas en horas punta.", hook: "Llamadas perdidas", proposal: "Oficina virtual con IA",
            callScript: ["Saluda", "Pregunta por las llamadas perdidas", "Propón la visita"], likelyObjections: [{ q: "Es caro", a: "Se compara con lo que se pierde" }], bestTime: null };
        default:
          throw new Error(`MockLlm: sin respuesta para ${req.schemaName}`);
      }
    })();
    return { output: req.schema.parse(out), tokens, costUsd: 0 };
  }
}

const QUALITY_BAD_SOURCES = new Set(["directorio-antiguo", "lista-comprada-2019"]);

export class MockLeadSource implements LeadSourceConnector {
  status() { return mock("leads", "Fuentes de leads", "Generador de empresas españolas simuladas"); }
  async fetch(source: string, max: number) {
    const n = rng.int(Math.max(1, Math.floor(max / 2)), max);
    const bad = QUALITY_BAD_SOURCES.has(source);
    const leads = Array.from({ length: n }, () => {
      const c = fakeCompany(rng);
      return {
        company: c.company, sector: c.sector, city: c.city, employees: c.employees, website: `https://${c.domain}`,
        email: rng.chance(bad ? 0.9 : 0.6) ? `${rng.pick(["info", "hola", "contacto", "recepcion"])}@${c.domain}` : null,
        phone: rng.chance(0.5) ? fakePhone(rng) : null, source,
      };
    });
    return { leads, tokens: 0, costUsd: 0 };
  }
}

export class MockEnrichment implements EnrichmentConnector {
  status() { return mock("enrichment", "Enriquecimiento"); }
  async enrich(lead: Parameters<EnrichmentConnector["enrich"]>[0]) {
    const found = rng.chance(0.85);
    const domain = lead.metadata.website ? String(lead.metadata.website).replace(/^https?:\/\//, "") : null;
    return {
      found,
      contact: found ? fakeContact(rng) : undefined,
      email: lead.email ?? (found && domain && rng.chance(0.7) ? `info@${domain}` : null),
      phone: lead.phone ?? (found && rng.chance(0.6) ? fakePhone(rng) : null),
      employees: lead.employees,
      tokens: 0, costUsd: 0,
    };
  }
}

export class MockMessaging implements MessagingConnector {
  constructor(private readonly channel: "email" | "whatsapp") {}
  status() { return mock(this.channel, this.channel === "email" ? "Email" : "WhatsApp"); }
  async send(_msg: Parameters<MessagingConnector["send"]>[0], ctx: Parameters<MessagingConnector["send"]>[1]) {
    const r = ctx.rng;
    const bounceP = this.channel === "email" ? 0.006 + (1 - ctx.sourceQuality) * 0.12 : 0.01;
    if (r.chance(bounceP)) return { status: "bounced" as const, tokens: 0, costUsd: 0.0004 };
    const replyP = Math.min(0.6, ctx.variantReplyRate * ctx.sectorAffinity * (this.channel === "whatsapp" ? 1.8 : 1));
    const spam = r.chance(this.channel === "email" ? 0.0015 + (1 - ctx.sourceQuality) * 0.01 : 0.003);
    const reply = !spam && r.chance(replyP);
    return {
      status: "delivered" as const, tokens: 0, costUsd: this.channel === "email" ? 0.0004 : 0.005,
      simulated: { spamComplaint: spam, replyInTicks: reply ? r.int(2, 12) : undefined, unsubscribe: !reply && r.chance(0.004) },
    };
  }
}

const OBJECTIONS = ["Es caro", "Ya tenemos proveedor", "No tengo tiempo", "Prefiero que me escriban",
  "Lo tiene que aprobar mi socio", "Nos preocupa la privacidad de los datos de pacientes"];

export class MockVoice implements VoiceConnector {
  status() { return mock("voice", "Voz / telefonía"); }
  async call(_lead: Parameters<VoiceConnector["call"]>[0], _script: string, ctx: Parameters<VoiceConnector["call"]>[2]): Promise<CallResult> {
    const r = ctx.rng;
    const roll = r.next();
    const interestedP = Math.min(0.3, 0.13 * ctx.sectorAffinity);
    const outcome = roll < 0.4 ? "no_answer" : roll < 0.4 + interestedP ? "interested"
      : roll < 0.4 + interestedP + 0.18 ? "objection" : roll < 0.97 ? "not_interested" : "do_not_call";
    return {
      outcome, objection: outcome === "objection" ? r.pick(OBJECTIONS) : undefined,
      durationSec: outcome === "no_answer" ? 0 : r.int(40, 420), tokens: 0, costUsd: outcome === "no_answer" ? 0.01 : 0.09,
    };
  }
}

export class MockCalendar implements CalendarConnector {
  status() { return mock("calendar", "Calendario"); }
  async book() {
    const d = new Date(Date.now() + rng.int(1, 6) * 86400000);
    d.setHours(rng.pick([9, 10, 11, 12, 16, 17]), rng.pick([0, 30]), 0, 0);
    return { booked: rng.chance(0.9), slot: d.toISOString(), tokens: 0, costUsd: 0 };
  }
}

/** Meta Ads sin backend: análisis de la cuenta DEMO del módulo (datos ficticios, marcados como demo). */
export class MockMetaAds implements MetaAdsConnector {
  status() { return mock("metaads", "Meta Ads (módulo agencia)"); }
  async analyze(): Promise<MetaAdsAnalysis> { return structuredClone(metaAdsDemo) as MetaAdsAnalysis; }
  async requestCampaign(_brief?: MetaAdsBrief): Promise<MetaAdsCampaignRequest> {
    return { queued: false, status: "SIMULADO",
      note: "Simulación: conecta el backend Python (AGENCY_API_URL y AGENCY_API_KEY) para planificar y encolar campañas reales en pausa." };
  }
}

export class MockCrm implements CrmConnector {
  status() { return mock("crm", "CRM / webhooks"); }
  async push() { /* sin efecto en simulación */ }
}
