// Modelo de dinero (Hormozi): oferta de entrada gratis -> oferta principal con cuota mensual,
// downsell para quien no puede pagar la principal y upsell para quien ya confió.
// Importes en EUR sin IVA; costes = coste directo de entregar. Ajusta a tu tarifa real.

export interface Offer {
  id: string;
  name: string;
  kind: "attraction" | "core" | "downsell" | "upsell";
  setup: number;
  monthly: number;
  setupCost: number;
  monthlyCost: number;
  promise: string;
}

export const OFFERS: Record<"attraction" | "core" | "downsell" | "upsell", Offer> = {
  attraction: { id: "auditoria", name: "Auditoría de llamadas perdidas (gratis)", kind: "attraction", setup: 0, monthly: 0, setupCost: 40, monthlyCost: 0,
    promise: "En 15 minutos le decimos cuántas llamadas y citas pierde al mes y cuánto le cuesta." },
  core: { id: "recepcionista-pro", name: "Recepcionista IA 24/7 + automatizaciones", kind: "core", setup: 1900, monthly: 290, setupCost: 700, monthlyCost: 110,
    promise: "Ninguna llamada sin atender, citas en agenda solas. Si en 30 días no recupera más de lo que paga, le devolvemos la cuota." },
  downsell: { id: "recepcionista-esencial", name: "Plan Esencial (solo recepcionista IA)", kind: "downsell", setup: 490, monthly: 149, setupCost: 180, monthlyCost: 60,
    promise: "Lo imprescindible para no perder llamadas, sin implantación compleja." },
  upsell: { id: "pack-crecimiento", name: "Pack Crecimiento (web de conversión + CRM)", kind: "upsell", setup: 1800, monthly: 0, setupCost: 650, monthlyCost: 0,
    promise: "Más citas entrantes y seguimiento automático de cada contacto." },
};

/** Beneficio bruto esperado de un cliente durante toda su vida. */
export function lifetimeGrossProfit(d: { setup: number; monthly: number; setupCost: number; monthlyCost: number }, months: number): number {
  return d.setup - d.setupCost + (d.monthly - d.monthlyCost) * months;
}
