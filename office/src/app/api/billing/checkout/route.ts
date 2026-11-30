import { z } from "zod";

import { publicOrigin } from "@/platform/notify";
import { body, handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";
import { createCheckout, stripeEnabled } from "@/platform/stripe";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ plan: z.enum(["starter", "growth", "scale"]) }).strict();

export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "billing");
    // Para suscribirse hace falta un email verificado (recibos, avisos de cobro y recuperación de la cuenta)
    if (stripeEnabled() && !ctx.user.emailVerified) throw new PlatformError("Confirma tu email antes de elegir un plan (revisa tu correo o reenvía el enlace)", 403);
    const origin = publicOrigin(req);
    return { url: await createCheckout(getPlatform(), ctx.workspace, (await body(req, Body)).plan, ctx.user.email, origin) };
  });
}
