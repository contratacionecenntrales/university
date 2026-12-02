import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requireSession } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    return getPlatform().sessionsOf(s.user.id, s.session.id);
  });
}

const Del = z.union([z.object({ id: z.string().min(8).max(64) }).strict(), z.object({ others: z.literal(true) }).strict()]);

/** Cierra una sesión concreta o todas las demás (la actual se cierra con «Salir»). */
export function DELETE(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    return { closed: await getPlatform().revokeSessions(s.user.id, s.session.id, await body(req, Del)) };
  });
}
