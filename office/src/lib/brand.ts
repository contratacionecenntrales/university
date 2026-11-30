/** Marca del producto (configurable por variables de entorno públicas). */
export const BRAND = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME ?? "Atlas IA",
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE ?? "Tu equipo comercial de agentes de IA, trabajando 24/7",
  company: process.env.NEXT_PUBLIC_LEGAL_NAME ?? "Tu Empresa S.L.",
  supportEmail: process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "soporte@tu-dominio.com",
};
