import { NextResponse, type NextRequest } from "next/server";

/**
 * Autenticación básica opcional del panel y la API interna.
 * Activa con OFFICE_ADMIN_PASSWORD (usuario: OFFICE_ADMIN_USER, por defecto "admin").
 * Los webhooks usan su propio secreto (WEBHOOK_SECRET).
 */
export function middleware(req: NextRequest) {
  const password = process.env.OFFICE_ADMIN_PASSWORD;
  if (!password || req.nextUrl.pathname.startsWith("/api/webhooks/")) return NextResponse.next();
  const user = process.env.OFFICE_ADMIN_USER ?? "admin";
  const header = req.headers.get("authorization") ?? "";
  const [scheme, encoded] = header.split(" ");
  if (scheme === "Basic" && encoded) {
    let decoded = "";
    try { decoded = atob(encoded); } catch { /* base64 inválido -> 401 */ }
    const i = decoded.indexOf(":"); // la contraseña puede contener ":"
    if (i > 0 && decoded.slice(0, i) === user && decoded.slice(i + 1) === password) return NextResponse.next();
  }
  return new NextResponse("Autenticación requerida", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Oficina virtual"' } });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
