import { getEngine } from "@/orchestrator/engine";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  return handle(async () => {
    const e = await getEngine();
    return { ...(await e.snapshot()), running: e.running };
  });
}
