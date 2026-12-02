import { NextResponse } from "next/server";
import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requestMeta, setSessionCookie } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ challenge: z.string().max(200), code: z.string().max(20) }).strict();

/** Segundo paso del login: código de la app o de recuperación. */
export function POST(req: Request) {
  return handle(async () => {
    const b = await body(req, Body);
    const r = await getPlatform().completeMfa(b.challenge, b.code, requestMeta(req));
    return setSessionCookie(NextResponse.json({ user: r.user }), req, r.token);
  });
}
