import { handle } from "@/lib/http";
import { requireSession } from "@/platform/http";
import { PLANS, workspaceUsable } from "@/platform/plans";
import { getPlatform } from "@/platform/service";
import { ROLE_PERMISSIONS } from "@/platform/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Usuario, espacios a los que pertenece y el espacio actual (con rol, plan y estado). */
export function GET(req: Request) {
  return handle(async () => {
    const s = await requireSession(req);
    const p = getPlatform();
    const list = await p.workspacesOf(s.user.id);
    let current = list.find((x) => x.workspace.id === s.session.workspaceId) ?? null;
    if (!current && s.session.workspaceId && s.user.superAdmin) {
      const ws = await p.store.read((d) => d.workspaces.find((w) => w.id === s.session.workspaceId) ?? null);
      if (ws) current = { workspace: ws, role: "admin" };
    }
    const view = (x: NonNullable<typeof current>) => {
      const { webhookSecret: _secret, ...w } = x.workspace;
      return { ...w, role: x.role, permissions: ROLE_PERMISSIONS[x.role], planInfo: PLANS[w.plan], usable: workspaceUsable(x.workspace) };
    };
    return {
      user: s.user,
      workspaces: list.map((x) => ({ id: x.workspace.id, name: x.workspace.name, kind: x.workspace.kind, role: x.role })),
      current: current ? view(current) : null,
    };
  });
}
