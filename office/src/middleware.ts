import { NextResponse, type NextRequest } from "next/server";

/**
 * Plataforma SaaS:
 * - Páginas privadas (/app, /admin): sin cookie de sesión → /login. La sesión se valida en el servidor.
 * - API: cada ruta comprueba sesión, espacio de trabajo y rol. Aquí solo se añade la protección CSRF:
 *   las peticiones que modifican algo desde un navegador deben venir del mismo origen.
 * - Webhooks (/api/webhooks, /api/billing/webhook) usan sus propios secretos y quedan fuera del control de origen.
 */
const PRIVATE_PAGES = /^\/(app|admin)(\/|$)/;
const ORIGIN_EXEMPT = /^\/api\/(webhooks|billing\/webhook)(\/|$)/;

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  if (PRIVATE_PAGES.test(pathname) && !req.cookies.get("sid")?.value) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }

  if (pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !ORIGIN_EXEMPT.test(pathname)) {
    const origin = req.headers.get("origin");
    if (origin) {
      const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
      let ok = false;
      try { ok = new URL(origin).host === host; } catch { ok = false; }
      if (!ok) return NextResponse.json({ error: "Origen no permitido" }, { status: 403 });
    }
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"] };
