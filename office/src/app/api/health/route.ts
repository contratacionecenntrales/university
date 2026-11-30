import { NextResponse } from "next/server";

import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Comprobación de salud para el balanceador / Docker. */
export async function GET() {
  try {
    await getPlatform().store.read((d) => d.version);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
