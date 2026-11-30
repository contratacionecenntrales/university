import { publicOrigin } from "@/platform/notify";
import { handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { createPortal } from "@/platform/stripe";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "billing");
    return { url: await createPortal(ctx.workspace, publicOrigin(req)) };
  });
}
