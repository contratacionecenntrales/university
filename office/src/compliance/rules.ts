// Reglas legales por país, como código: antes de escribir o llamar en frío, el agente comprueba la base legal.
// Resumen conservador para automatizar; NO es asesoramiento jurídico. Cada país debe revisarlo un abogado
// antes de activarlo. Ante la duda, la regla es la más estricta («consentimiento»).
import type { Lead, OfficeData } from "@/domain/types";

/** Email comercial en frío a empresas: permitido, solo a sociedades (no autónomos) o con consentimiento previo. */
export type ColdEmailRule = "allowed" | "corporate_only" | "consent";

export interface CountryRule {
  country: string;
  label: string;
  coldEmail: ColdEmailRule;
  law: string;
  note: string;
}

export const COUNTRY_RULES: Record<string, CountryRule> = {
  ES: { country: "ES", label: "España", coldEmail: "consent", law: "LSSI-CE art. 21 · RGPD",
    note: "El email comercial no solicitado necesita consentimiento previo, también entre empresas." },
  DE: { country: "DE", label: "Alemania", coldEmail: "consent", law: "UWG §7 · RGPD", note: "Muy restrictivo: consentimiento previo." },
  IT: { country: "IT", label: "Italia", coldEmail: "consent", law: "Codice Privacy art. 130 · RGPD", note: "Consentimiento previo." },
  PT: { country: "PT", label: "Portugal", coldEmail: "consent", law: "Lei 41/2004 · RGPD", note: "Tratado como consentimiento previo (regla conservadora)." },
  FR: { country: "FR", label: "Francia", coldEmail: "allowed", law: "CPCE L34-5 · criterio CNIL · RGPD",
    note: "Entre profesionales, si el mensaje tiene que ver con su actividad y hay baja." },
  GB: { country: "GB", label: "Reino Unido", coldEmail: "corporate_only", law: "PECR · UK GDPR",
    note: "A sociedades con baja; a autónomos y particulares, consentimiento." },
  US: { country: "US", label: "Estados Unidos", coldEmail: "allowed", law: "CAN-SPAM · TCPA (voz y SMS)",
    note: "Email con identificación, dirección postal y baja. Llamadas y SMS con voz de IA, solo con consentimiento." },
  CA: { country: "CA", label: "Canadá", coldEmail: "consent", law: "CASL", note: "Consentimiento; implícito si la dirección está publicada y el mensaje es de su cargo." },
};

const DEFAULT_RULE: Omit<CountryRule, "country" | "label"> = { coldEmail: "consent", law: "—", note: "País sin revisar: se aplica la regla más estricta." };
/** Frase que el responsable escribe para autorizar el email en frío en un país que exige consentimiento. */
export const CONFIRM_PHRASE = "ASUMO LA RESPONSABILIDAD";

export const ruleFor = (country: string): CountryRule => COUNTRY_RULES[country.toUpperCase()] ?? { country: country.toUpperCase(), label: country.toUpperCase(), ...DEFAULT_RULE };

/** Direcciones genéricas de empresa (no identifican a una persona: menos riesgo RGPD). */
const GENERIC = /^(info|informacion|información|contacto|contact|hola|hello|admin|administracion|administración|oficina|office|recepcion|recepción|reservas|bookings|clinica|clínica|consultas|citas|comercial|ventas|sales|direccion|dirección|gerencia|empresa|general|atencion|atención|secretaria|secretaría|despacho|taller|pedidos)([._-]?\d*)?@/i;
export const isGenericAddress = (email: string | null | undefined): boolean => !!email && GENERIC.test(email.trim());

export const countryOf = (d: OfficeData, lead: Lead): string =>
  String(lead.metadata.country ?? d.campaign?.country ?? d.policy.compliance?.country ?? "ES").toUpperCase();

/** Ya hay relación: nos escribió, pidió algo, respondió o dio su consentimiento. */
export const hasRelationship = (lead: Lead): boolean =>
  !!(lead.metadata.inbound || lead.metadata.replied || lead.metadata.consent || lead.metadata.referredBy || lead.stage === "won");

export interface Basis { ok: boolean; reason: string }

/** ¿Se le puede escribir un email comercial a este lead? (solo se aplica en modo real) */
export function emailBasis(d: OfficeData, lead: Lead): Basis {
  if (hasRelationship(lead)) return { ok: true, reason: "relación previa o consentimiento" };
  const country = countryOf(d, lead);
  const rule = ruleFor(country);
  const generic = isGenericAddress(lead.email);
  if (rule.coldEmail === "allowed") return { ok: true, reason: `${rule.label}: permitido entre empresas (${rule.law})` };
  if (rule.coldEmail === "corporate_only") {
    return generic ? { ok: true, reason: `${rule.label}: dirección de empresa (${rule.law})` }
      : { ok: false, reason: `${rule.label}: dirección personal; necesita consentimiento (${rule.law})` };
  }
  // Consentimiento previo: solo con la aceptación expresa del responsable y a direcciones genéricas de empresa
  const ack = d.policy.compliance?.coldEmailAck?.[country];
  if (!ack) return { ok: false, reason: `${rule.label}: el email en frío necesita consentimiento previo (${rule.law}); no lo has autorizado en Ajustes → Empresa` };
  if (!generic) return { ok: false, reason: `${rule.label}: dirección personal; solo se escribe a direcciones genéricas de empresa` };
  return { ok: true, reason: `${rule.label}: autorizado por ${ack.by} bajo su responsabilidad (${rule.law})` };
}

/** Llamadas con voz de IA: solo a quien ya tiene relación (respondió, pidió o consintió), en cualquier país. */
export function voiceBasis(lead: Lead): Basis {
  return hasRelationship(lead) ? { ok: true, reason: "relación previa" } : { ok: false, reason: "llamada con voz de IA sin relación previa" };
}
