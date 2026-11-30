import { handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Genera un secreto nuevo para los webhooks entrantes (el anterior deja de valer al instante). */
export function POST(req: Request) {
  return handle(async () => ({ secret: await getPlatform().rotateWebhookSecret(await requireAccess(req, "configure")) }));
}
