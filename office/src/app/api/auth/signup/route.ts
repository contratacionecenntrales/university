import { NextResponse } from "next/server";
import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requestMeta, setSessionCookie } from "@/platform/http";
import { emailOrigin, notify } from "@/platform/notify";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  email: z.string().max(200),
  name: z.string().max(120),
  password: z.string().max(200),
  company: z.string().max(120).optional(),
  kind: z.enum(["live", "demo"]).optional(),
  inviteToken: z.string().max(200).optional(),
  acceptTerms: z.literal(true, { message: "Debes aceptar los términos y la política de privacidad" }),
}).strict();

export function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const r = await getPlatform().signup(b, requestMeta(req));
    await getEngines().get(r.workspace); // crea sus datos iniciales
    if (r.verifyToken) {
      try { await notify.verify(r.user.email, r.user.name, r.verifyToken, emailOrigin(req)); }
      catch (e) { console.error("[email] verificación no enviada:", (e as Error).message); } // el alta no falla por el email
    }
    return setSessionCookie(NextResponse.json({ user: r.user, workspace: { id: r.workspace.id, name: r.workspace.name, kind: r.workspace.kind } }), req, r.token);
  });
}
