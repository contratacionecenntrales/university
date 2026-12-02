import { z } from "zod";

import { body, handle } from "@/lib/http";
import { BRAND } from "@/lib/brand";
import { requireSession } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("setup") }).strict(),
  z.object({ action: z.literal("enable"), code: z.string().max(20) }).strict(),
  z.object({ action: z.literal("disable"), password: z.string().max(200), code: z.string().max(20) }).strict(),
]);

/** Verificación en dos pasos: setup (QR) → enable (código, devuelve códigos de recuperación) · disable. */
export function POST(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    const b = await body(req, Body);
    const p = getPlatform();
    if (b.action === "setup") {
      const r = await p.mfaSetup(s.user.id, BRAND.name);
      const QR = await import("qrcode");
      return { secret: r.secret, qr: await QR.toDataURL(r.url, { margin: 1, width: 220 }) };
    }
    if (b.action === "enable") return p.mfaEnable(s.user.id, b.code);
    await p.mfaDisable(s.user.id, b.password, b.code);
    return { ok: true };
  });
}
