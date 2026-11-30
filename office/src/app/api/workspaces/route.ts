import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngines } from "@/platform/engines";
import { requireSession } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    return (await getPlatform().workspacesOf(s.user.id)).map((x) => ({ id: x.workspace.id, name: x.workspace.name, kind: x.workspace.kind, role: x.role }));
  });
}

const Body = z.object({ name: z.string().max(120), kind: z.enum(["live", "demo"]) }).strict();

/** Crea un espacio (real o de demostración para ventas) y pasa a él. */
export function POST(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    const b = await body(req, Body);
    const p = getPlatform();
    const ws = await p.createWorkspace(s.user.id, b.name, b.kind);
    await getEngines().get(ws);
    await p.switchWorkspace(s.session.id, s.user.id, ws.id);
    return { id: ws.id, name: ws.name, kind: ws.kind };
  });
}
