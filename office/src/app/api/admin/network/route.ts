import { handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireSuperAdmin } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Recalcula ya la red anónima entre empresas (se hace sola cada hora). Devuelve solo cifras agregadas. */
export function POST(req: Request) {
  return handle(async () => {
    await requireSuperAdmin(req);
    const n = await getEngines().refreshNetwork();
    return { ok: true, contributors: n.contributors, sectors: Object.keys(n.sectors).length };
  });
}
