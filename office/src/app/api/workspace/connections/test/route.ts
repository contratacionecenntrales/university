import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const FIELDS = {
  leads: "leadsWebhookUrl", enrichment: "enrichWebhookUrl", email: "emailWebhookUrl", whatsapp: "whatsappWebhookUrl",
  voice: "voiceWebhookUrl", calendar: "calendarWebhookUrl", crm: "crmWebhookUrl",
} as const;

const Body = z.object({ connector: z.enum(["llm", "leads", "enrichment", "email", "whatsapp", "voice", "calendar", "crm", "metaads"]) }).strict();

/**
 * Prueba una conexión sin efectos: los webhooks reciben {"test": true} con la cabecera X-Connection-Test: 1
 * (tus flujos deben responder 200 sin enviar nada). La IA se prueba con una llamada mínima.
 */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    if (ctx.workspace.kind === "demo") return { ok: true, detail: "Espacio de demostración: conectores simulados" };
    const { connector } = await body(req, Body);
    const c = await getPlatform().credentials(ctx.workspace.id);
    const started = Date.now();
    try {
      if (connector === "llm") {
        const key = c.anthropicApiKey || process.env.PLATFORM_ANTHROPIC_API_KEY;
        if (!key) throw new PlatformError("Sin clave de IA configurada");
        const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`Claude respondió ${res.status}`);
      } else if (connector === "metaads") {
        const url = c.metaAdsServiceUrl || process.env.META_ADS_SERVICE_URL;
        const key = c.metaAdsServiceKey || process.env.META_ADS_SERVICE_KEY;
        if (!url || !key) throw new PlatformError("Falta la URL o la clave del servicio de Meta Ads");
        if (!c.metaAccessToken || !c.metaAccount) throw new PlatformError("Falta el token o la cuenta de Meta de la empresa");
        const res = await fetch(`${url.replace(/\/$/, "")}/api/meta-ads/health`, {
          headers: { "X-API-Key": key }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`Servicio de Meta Ads respondió ${res.status}`);
      } else {
        const url = c[FIELDS[connector]];
        if (!url) throw new PlatformError("Sin URL configurada");
        const res = await fetch(url, {
          method: "POST", signal: AbortSignal.timeout(15_000),
          headers: { "Content-Type": "application/json", "X-Connection-Test": "1", ...(c.outboundToken ? { Authorization: `Bearer ${c.outboundToken}` } : {}) },
          body: JSON.stringify({ test: true, connector }),
        });
        if (!res.ok) throw new Error(`Respondió ${res.status}`);
      }
      return { ok: true, ms: Date.now() - started };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}
