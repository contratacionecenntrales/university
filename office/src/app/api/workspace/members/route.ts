import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { emailOrigin, notify, publicOrigin } from "@/platform/notify";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => getPlatform().members((await requireAccess(req, "read")).workspace.id));
}

const Invite = z.object({ email: z.string().max(200), role: z.enum(["admin", "member", "viewer"]) }).strict();

/** Invita a alguien: devuelve el enlace de invitación (envíalo por tu canal o con el email transaccional). */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    const b = await body(req, Invite);
    const token = await getPlatform().invite(ctx, b.email, b.role);
    let origin: string | null = null;
    try { origin = emailOrigin(req); } catch (e) { console.error("[email]", (e as Error).message); }
    // Sin URL pública fiable no se envía email; el enlace se muestra solo a quien invita (sesión autenticada)
    const inviteUrl = `${origin ?? publicOrigin(req)}/invite/${token}`;
    const emailed = origin ? await notify.invite(b.email.trim().toLowerCase(), ctx.user.name, ctx.workspace.name, b.role, inviteUrl) : false;
    return { inviteUrl, emailed };
  });
}

const RolePatch = z.object({ userId: z.string().max(60), role: z.enum(["owner", "admin", "member", "viewer"]) }).strict();

export function PATCH(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    const b = await body(req, RolePatch);
    await getPlatform().setRole(ctx, b.userId, b.role);
    return { ok: true };
  });
}

const Remove = z.object({ userId: z.string().max(60) }).strict();

export function DELETE(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "configure");
    await getPlatform().removeMember(ctx, (await body(req, Remove)).userId);
    return { ok: true };
  });
}
