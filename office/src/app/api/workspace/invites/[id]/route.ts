import { handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    await getPlatform().revokeInvite(ctx, (await params).id);
    return { ok: true };
  });
}
