import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requireSession } from "@/platform/http";
import { notify } from "@/platform/notify";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ current: z.string().max(200), next: z.string().max(200) }).strict();

/** Cambia la contraseña y cierra el resto de sesiones. */
export function POST(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    const b = await body(req, Body);
    await getPlatform().changePassword(s.user.id, b.current, b.next, s.session.id);
    await notify.passwordChanged(s.user.email, s.user.name);
    return { ok: true };
  });
}
