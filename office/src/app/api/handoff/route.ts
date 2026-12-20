import { handle } from "@/lib/http";
import { engineFor } from "@/platform/http";
import { handoffItems } from "@/orchestrator/snapshot";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Bandeja de interesados listos (con ficha de visita). */
export function GET(req: Request) {
  return handle(async () => (await engineFor(req, "read")).store.read((d) => handoffItems(d)));
}
