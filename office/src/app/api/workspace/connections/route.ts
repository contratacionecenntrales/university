import { z } from "zod";

import { connectorStatuses } from "@/connectors";
import { publicOrigin } from "@/platform/notify";
import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireAccess, workspaceEngine } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Conexiones del espacio: valores (secretos enmascarados), estado de cada conector y datos de webhooks entrantes. */
export function GET(req: Request) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "configure");
    const p = getPlatform();
    const origin = publicOrigin(req);
    const ws = await p.store.read((d) => d.workspaces.find((w) => w.id === access.workspace.id)!);
    return {
      kind: ws.kind,
      metaAdsServiceProvided: !!(process.env.META_ADS_SERVICE_URL && process.env.META_ADS_SERVICE_KEY),
      values: ws.kind === "live" ? await p.credentialsView(ws.id) : {},
      statuses: connectorStatuses(engine.connectors),
      inbound: {
        secret: ws.webhookSecret,
        events: `${origin}/api/webhooks/${ws.id}/events`,
        leads: `${origin}/api/webhooks/${ws.id}/leads`,
      },
    };
  });
}

const Put = z.object({
  anthropicApiKey: z.string().max(4000).optional(),
  leadsWebhookUrl: z.string().max(2000).optional(),
  enrichWebhookUrl: z.string().max(2000).optional(),
  emailWebhookUrl: z.string().max(2000).optional(),
  whatsappWebhookUrl: z.string().max(2000).optional(),
  voiceWebhookUrl: z.string().max(2000).optional(),
  calendarWebhookUrl: z.string().max(2000).optional(),
  crmWebhookUrl: z.string().max(2000).optional(),
  outboundToken: z.string().max(4000).optional(),
  metaAdsServiceUrl: z.string().max(2000).optional(),
  metaAdsServiceKey: z.string().max(4000).optional(),
  metaAccessToken: z.string().max(4000).optional(),
  metaAccount: z.union([z.string().max(20000), z.record(z.string(), z.unknown()), z.null()]).optional(),
}).strict();

export function PUT(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    await getPlatform().saveCredentials(ctx, await body(req, Put));
    await getEngines().refresh(ctx.workspace.id);
    const engine = await getEngines().get(ctx.workspace);
    return { ok: true, statuses: connectorStatuses(engine.connectors), values: await getPlatform().credentialsView(ctx.workspace.id) };
  });
}
