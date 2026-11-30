import { NextResponse } from "next/server";
import { z } from "zod";

import { body, handle } from "@/lib/http";
import { requestMeta, setSessionCookie } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ email: z.string().max(200), password: z.string().max(200) }).strict();

export function POST(req: Request) {
  return handle(async () => {
    const r = await getPlatform().login(await body(req, Body), requestMeta(req));
    return setSessionCookie(NextResponse.json({ user: r.user }), req, r.token);
  });
}
