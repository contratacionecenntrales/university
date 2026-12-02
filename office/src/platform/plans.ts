// Planes de suscripción y sus límites. Los precios son de ejemplo: ajústalos y crea los precios en Stripe
// (STRIPE_PRICE_STARTER / STRIPE_PRICE_GROWTH / STRIPE_PRICE_SCALE).
import type { PlanId, Workspace } from "./types";

export interface Plan {
  id: PlanId;
  name: string;
  priceEur: number;
  tagline: string;
  seats: number;
  /** Tope de envíos diarios (la política del espacio nunca puede superarlo). */
  maxDailySends: number;
  /** IA incluida (clave de la plataforma). Si no, la empresa usa su propia clave de Claude. */
  aiIncluded: boolean;
  /** Gasto máximo de IA incluida al mes (USD). Con clave propia de la empresa no hay límite. */
  aiBudgetUsdMonth: number;
  channels: { whatsapp: boolean; voice: boolean; metaAds: boolean };
  highlights: string[];
}

export const PLANS: Record<PlanId, Plan> = {
  starter: {
    id: "starter", name: "Starter", priceEur: 149, tagline: "Para empezar a captar con IA",
    seats: 3, maxDailySends: 100, aiIncluded: true, aiBudgetUsdMonth: 25, channels: { whatsapp: false, voice: false, metaAds: false },
    highlights: ["17 agentes de IA y Jarvis", "Email y fuentes de leads", "Hasta 100 envíos/día", "IA incluida (hasta 25 $/mes)", "3 usuarios"],
  },
  growth: {
    id: "growth", name: "Growth", priceEur: 399, tagline: "El equipo comercial completo",
    seats: 10, maxDailySends: 400, aiIncluded: true, aiBudgetUsdMonth: 80, channels: { whatsapp: true, voice: true, metaAds: true },
    highlights: ["Todo lo de Starter", "WhatsApp, agente de voz y agenda", "Agencia de Meta Ads", "Hasta 400 envíos/día", "IA incluida (hasta 80 $/mes)", "10 usuarios"],
  },
  scale: {
    id: "scale", name: "Scale", priceEur: 990, tagline: "Volumen y varios equipos",
    seats: 50, maxDailySends: 2000, aiIncluded: true, aiBudgetUsdMonth: 300, channels: { whatsapp: true, voice: true, metaAds: true },
    highlights: ["Todo lo de Growth", "Hasta 2.000 envíos/día", "IA incluida (hasta 300 $/mes)", "50 usuarios", "Soporte prioritario"],
  },
};

export const TRIAL_DAYS = 14;

/** ¿Puede trabajar el espacio? (prueba vigente o suscripción activa; los de demostración siempre). */
export function workspaceUsable(w: Workspace, now = new Date()): { ok: boolean; reason?: string } {
  if (w.suspended) return { ok: false, reason: "Espacio suspendido por la plataforma. Contacta con soporte." };
  if (w.kind === "demo") return { ok: true };
  if (w.status === "active") return { ok: true };
  if (w.status === "trialing") {
    if (!w.trialEndsAt || new Date(w.trialEndsAt) > now) return { ok: true };
    return { ok: false, reason: "La prueba gratuita ha terminado: elige un plan en Ajustes → Facturación." };
  }
  if (w.status === "past_due") return { ok: true, reason: "Pago pendiente: actualiza el método de pago para no perder el servicio." };
  return { ok: false, reason: "Suscripción cancelada: elige un plan en Ajustes → Facturación." };
}

export function stripePriceId(plan: PlanId): string | undefined {
  return process.env[`STRIPE_PRICE_${plan.toUpperCase()}`];
}

export function planForPrice(priceId: string): PlanId | null {
  return (Object.keys(PLANS) as PlanId[]).find((p) => stripePriceId(p) === priceId) ?? null;
}
