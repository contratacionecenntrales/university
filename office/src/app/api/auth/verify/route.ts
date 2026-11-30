import { handle } from "@/lib/http";
import { requireSession } from "@/platform/http";
import { emailOrigin, notify } from "@/platform/notify";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Reenvía el enlace de verificación del email. */
export function POST(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    const r = await getPlatform().requestEmailVerification(s.user.id);
    if (!r) return { ok: true, alreadyVerified: true };
    const sent = await notify.verify(r.email, r.name, r.token, emailOrigin(req));
    return { ok: true, sent };
  });
}
