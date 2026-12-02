// Ayudas para las rutas de la API: sesión por cookie, permisos por rol y motor del espacio de trabajo.
import { NextResponse } from "next/server";

import type { Engine } from "@/orchestrator/engine";

import { getEngines } from "./engines";
import { getPlatform, PlatformError, type AccessContext, type RequestMeta } from "./service";
import type { Permission } from "./types";

export const SESSION_COOKIE = "sid";
const MAX_AGE = 30 * 86_400;

export function requestMeta(req: Request): RequestMeta {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return { ip: fwd || req.headers.get("x-real-ip") || null, userAgent: req.headers.get("user-agent") };
}

export function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function secureCookies(req: Request): boolean {
  if (process.env.COOKIE_SECURE === "0") return false;
  return process.env.NODE_ENV === "production" && (req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:" || process.env.COOKIE_SECURE === "1");
}

export function setSessionCookie(res: NextResponse, req: Request, token: string): NextResponse {
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secureCookies(req), path: "/", maxAge: MAX_AGE });
  return res;
}

export function clearSessionCookie(res: NextResponse): NextResponse {
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}

export async function requireSession(req: Request) {
  const s = await getPlatform().session(readCookie(req, SESSION_COOKIE));
  if (!s) throw new PlatformError("Inicia sesión para continuar", 401);
  return s;
}

/** Sesión + espacio de trabajo actual + permiso. */
export async function requireAccess(req: Request, perm: Permission): Promise<AccessContext> {
  const s = await requireSession(req);
  return getPlatform().access(s, s.session.workspaceId, perm);
}

/** Motor del espacio de trabajo actual, comprobando el permiso del rol. */
export async function workspaceEngine(req: Request, perm: Permission): Promise<{ engine: Engine; access: AccessContext }> {
  const access = await requireAccess(req, perm);
  return { engine: await getEngines().get(access.workspace), access };
}

export async function requireSuperAdmin(req: Request) {
  const s = await requireSession(req);
  if (!s.user.superAdmin) throw new PlatformError("No encontrado", 404);
  // Recomendado en producción: la consola de la plataforma exige verificación en dos pasos
  if (process.env.REQUIRE_ADMIN_2FA === "1" && !s.user.mfaEnabled) {
    throw new PlatformError("Activa la verificación en dos pasos (Mi cuenta) para usar la consola de la plataforma", 403);
  }
  return s;
}

/** Atajo: solo el motor del espacio actual. */
export async function engineFor(req: Request, perm: Permission): Promise<Engine> {
  return (await workspaceEngine(req, perm)).engine;
}
