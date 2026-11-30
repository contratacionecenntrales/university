import { handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireSuperAdmin } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => {
    await requireSuperAdmin(req);
    return { ...(await getPlatform().overview()), loadedEngines: getEngines().loaded().length };
  });
}
