import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform } from "@/platform/service";
import { createCheckout } from "@/platform/stripe";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ plan: z.enum(["starter", "growth", "scale"]) }).strict();

export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requireAccess(req, "billing");
    const origin = process.env.PUBLIC_URL ?? new URL(req.url).origin;
    return { url: await createCheckout(getPlatform(), ctx.workspace, (await body(req, Body)).plan, ctx.user.email, origin) };
  });
}
