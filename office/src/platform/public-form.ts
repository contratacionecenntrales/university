// Dueño del formulario de las páginas públicas por sector y ciudad: el espacio cuya clave está en PUBLIC_FORM_KEY
// (normalmente el de la propia agencia). Sin la variable, las páginas se ven pero el formulario no está activo.
import { BRAND } from "@/lib/brand";

import { getPlatform } from "./service";

export async function siteFormOwner(): Promise<{ key: string | null; name: string }> {
  const key = process.env.PUBLIC_FORM_KEY?.trim() || null;
  if (!key) return { key: null, name: BRAND.name };
  const ws = await getPlatform().workspaceByPublicKey(key).catch(() => null);
  return ws ? { key, name: ws.name } : { key: null, name: BRAND.name };
}
