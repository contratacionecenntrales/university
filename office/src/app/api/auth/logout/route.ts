import { NextResponse } from "next/server";

import { handle } from "@/lib/http";
import { clearSessionCookie, readCookie, SESSION_COOKIE } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(req: Request) {
  return handle(async () => {
    const t = readCookie(req, SESSION_COOKIE);
    if (t) await getPlatform().logout(t);
    return clearSessionCookie(NextResponse.json({ ok: true }));
  });
}
