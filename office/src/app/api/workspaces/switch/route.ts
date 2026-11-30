import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requireSession } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ id: z.string().max(60) }).strict();

export function POST(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    await getPlatform().switchWorkspace(s.session.id, s.user.id, (await body(req, Body)).id, s.user.superAdmin);
    return { ok: true };
  });
}
