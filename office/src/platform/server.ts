// Sesión en componentes de servidor (páginas): lee la cookie y devuelve el usuario y su espacio actual.
import { cookies } from "next/headers";

import { SESSION_COOKIE } from "./http";
import { PLANS, workspaceUsable } from "./plans";
import { getPlatform } from "./service";
import { ROLE_PERMISSIONS, type PublicUser, type Role, type Workspace } from "./types";

export type CurrentWorkspace = Omit<Workspace, "webhookSecret"> & {
  role: Role; permissions: readonly string[]; planInfo: (typeof PLANS)[keyof typeof PLANS]; usable: { ok: boolean; reason?: string };
};

export interface Me {
  user: PublicUser;
  workspaces: { id: string; name: string; kind: Workspace["kind"]; role: Role }[];
  current: CurrentWorkspace | null;
}

export async function getMe(): Promise<Me | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const p = getPlatform();
  const s = await p.session(token);
  if (!s) return null;
  const list = await p.workspacesOf(s.user.id);
  let cur = list.find((x) => x.workspace.id === s.session.workspaceId) ?? null;
  if (!cur && s.session.workspaceId && s.user.superAdmin) {
    const ws = await p.store.read((d) => d.workspaces.find((w) => w.id === s.session.workspaceId) ?? null);
    if (ws) cur = { workspace: ws, role: "admin" };
  }
  if (!cur && list[0]) cur = list[0];
  let current: CurrentWorkspace | null = null;
  if (cur) {
    const { webhookSecret: _s, ...w } = cur.workspace;
    current = { ...w, role: cur.role, permissions: ROLE_PERMISSIONS[cur.role], planInfo: PLANS[w.plan], usable: workspaceUsable(cur.workspace) };
  }
  return { user: s.user, workspaces: list.map((x) => ({ id: x.workspace.id, name: x.workspace.name, kind: x.workspace.kind, role: x.role })), current };
}
