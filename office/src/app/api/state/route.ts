import { engineFor } from "@/platform/http";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => {
    const e = await engineFor(req, "read");
    return { ...(await e.snapshot()), running: e.running };
  });
}
