import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requestMeta } from "@/platform/http";
import { emailOrigin, notify } from "@/platform/notify";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ email: z.string().max(200) }).strict();

/** Siempre responde lo mismo (no revela si el email tiene cuenta). */
export function POST(req: Request) {
  return handle(async () => {
    const { email } = await body(req, Body);
    const r = await getPlatform().requestPasswordReset(email, requestMeta(req));
    if (r) {
      try { await notify.reset(r.email, r.name, r.token, emailOrigin(req)); }
      catch (e) { console.error("[email] recuperación no enviada:", (e as Error).message); } // misma respuesta siempre
    }
    return { ok: true, message: "Si existe una cuenta con ese email, te hemos enviado un enlace para restablecer la contraseña." };
  });
}
