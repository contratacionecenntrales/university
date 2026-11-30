import { z } from "zod";

import { body, handle } from "@/lib/http";
import { notify } from "@/platform/notify";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ token: z.string().max(200), password: z.string().max(200) }).strict();

/** Nueva contraseña con el enlace del email. Cierra todas las sesiones; después se inicia sesión de nuevo. */
export function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const r = await getPlatform().resetPassword(b.token, b.password);
    await notify.passwordChanged(r.email, r.name);
    return { ok: true };
  });
}
