import { handle } from "@/lib/http";
import { requireSession } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Datos públicos de la invitación (para la página de alta). */
export function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  return handle(async () => {
    const info = await getPlatform().inviteInfo((await params).token);
    if (!info) throw new PlatformError("La invitación no es válida o ha caducado", 404);
    return info;
  });
}

/** Aceptar con la sesión actual (usuario que ya tenía cuenta). */
export function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return handle(async () => {
    const s = await requireSession(req);
    const w = await getPlatform().acceptInvite((await params).token, s.user.id, s.session.id);
    return { id: w.id, name: w.name };
  });
}
