import { handle } from "@/lib/http";
import { requireAccess } from "@/platform/http";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Formulario público del espacio: su clave (se crea la primera vez) y si alimenta las páginas por sector y ciudad. */
export function GET(req: Request) {
  return handle(async () => {
    const access = await requireAccess(req, "read");
    const key = await getPlatform().publicFormKey(access);
    return { key, formPath: `/f/${key}`, live: access.workspace.kind === "live", sitePages: process.env.PUBLIC_FORM_KEY === key };
  });
}
