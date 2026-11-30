import { handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => getPlatform().auditOf((await requireAccess(req, "configure")).workspace.id, 200));
}
