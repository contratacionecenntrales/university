import { NextResponse } from "next/server";

import { handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Exportación completa de los datos del espacio (portabilidad RGPD). No incluye secretos. */
export function GET(req: Request) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "owner");
    const data = await engine.store.read((d) => d);
    const meta = await getPlatform().exportWorkspaceMeta(access.workspace.id);
    await getPlatform().log({ workspaceId: access.workspace.id, userId: access.user.id, action: "workspace.exported" });
    return new NextResponse(JSON.stringify({ exportedAt: new Date().toISOString(), ...meta, data }, null, 1), {
      headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="export-${access.workspace.id}.json"` },
    });
  });
}
