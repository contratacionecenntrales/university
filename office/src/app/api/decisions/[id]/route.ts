import { z } from "zod";

import { body, handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";
import { ROLE_PERMISSIONS } from "@/platform/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ optionId: z.string().min(1), note: z.string().max(500).optional() });

export function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const id = decodeURIComponent((await params).id);
    const { optionId, note } = await body(req, Body);
    const { engine, access } = await workspaceEngine(req, "operate");
    const dec = await engine.store.read((d) => d.decisions.find((x) => x.id === id) ?? null);
    // Lo crítico (p. ej. crear campañas en Meta) lo decide un administrador o el propietario, y queda auditado
    if (dec?.risk === "critical" && !ROLE_PERMISSIONS[access.role].includes("configure")) {
      throw new PlatformError("Las decisiones críticas las aprueba un administrador o el propietario", 403);
    }
    await engine.resolve(id, optionId, note ?? "", access.user.email);
    if (dec?.risk === "critical") {
      await getPlatform().log({ workspaceId: access.workspace.id, userId: access.user.id, action: "decision.critical_resolved", detail: { title: dec.title, optionId } });
    }
    return { ok: true };
  });
}
