// Facturación con Stripe por su API REST (sin SDK): Checkout para suscribirse, portal de cliente y webhook firmado.
// Variables: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_STARTER|GROWTH|SCALE (y STRIPE_API_URL en pruebas).
import { createHmac } from "node:crypto";

import { safeEqual } from "./crypto";
import { planForPrice, PLANS, stripePriceId } from "./plans";
import { PlatformError, type Platform } from "./service";
import type { PlanId, SubscriptionStatus, Workspace } from "./types";

const api = () => (process.env.STRIPE_API_URL ?? "https://api.stripe.com").replace(/\/$/, "");
export const stripeEnabled = () => !!process.env.STRIPE_SECRET_KEY;

/** Codifica objetos anidados al formato de formulario de Stripe: a[b][0]=c. */
function form(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === "object" ? form(x as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe<T>(path: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new PlatformError("La facturación no está configurada (STRIPE_SECRET_KEY)", 409);
  const res = await fetch(`${api()}/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body: form(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Stripe: ${data.error?.message ?? res.status}`);
  return data;
}

export async function createCheckout(p: Platform, ws: Workspace, plan: PlanId, email: string, origin: string): Promise<string> {
  if (ws.kind !== "live") throw new PlatformError("Los espacios de demostración no se facturan", 409);
  if (!stripeEnabled()) throw new PlatformError("La facturación no está configurada (STRIPE_SECRET_KEY)", 409);
  const price = stripePriceId(plan);
  if (!price) throw new PlatformError(`Falta STRIPE_PRICE_${plan.toUpperCase()}`, 409);
  let customer = ws.billing.stripeCustomerId;
  if (!customer) {
    const c = await stripe<{ id: string }>("customers", { email, name: ws.name, metadata: { workspaceId: ws.id } }, `cust-${ws.id}`);
    customer = c.id;
    await p.setSubscription(ws.id, { billing: { stripeCustomerId: customer } }, null, "stripe.customer");
  }
  const s = await stripe<{ url: string }>("checkout/sessions", {
    mode: "subscription", customer, client_reference_id: ws.id,
    line_items: [{ price, quantity: 1 }],
    allow_promotion_codes: true,
    billing_address_collection: "required",
    tax_id_collection: { enabled: true },
    customer_update: { address: "auto", name: "auto" },
    automatic_tax: process.env.STRIPE_AUTOMATIC_TAX === "1" ? { enabled: true } : undefined,
    metadata: { workspaceId: ws.id, plan },
    subscription_data: { metadata: { workspaceId: ws.id, plan } },
    success_url: `${origin}/app/settings?tab=billing&checkout=ok`,
    cancel_url: `${origin}/app/settings?tab=billing&checkout=cancel`,
  });
  return s.url;
}

export async function createPortal(ws: Workspace, origin: string): Promise<string> {
  if (!ws.billing.stripeCustomerId) throw new PlatformError("Aún no hay suscripción: elige un plan primero", 409);
  const s = await stripe<{ url: string }>("billing_portal/sessions", { customer: ws.billing.stripeCustomerId, return_url: `${origin}/app/settings?tab=billing` });
  return s.url;
}

/** Verifica la cabecera Stripe-Signature (HMAC-SHA256 de "t.payload", tolerancia de 5 minutos). */
export function verifyStripeSignature(payload: string, header: string | null, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]).filter((x) => x.length === 2).map(([k, v]) => [k, v]));
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  return header.split(",").filter((kv) => kv.startsWith("v1=")).some((kv) => safeEqual(kv.slice(3), expected));
}

const STATUS: Record<string, SubscriptionStatus> = {
  active: "active", trialing: "active", past_due: "past_due", unpaid: "past_due", incomplete: "past_due",
  canceled: "canceled", incomplete_expired: "canceled", paused: "canceled",
};

interface StripeSub { id: string; customer: string; status: string; current_period_end?: number; metadata?: Record<string, string>;
  items?: { data?: { price?: { id?: string } }[] } }

/** Aplica un evento de Stripe. Devuelve el espacio afectado (o null). Idempotente por id de evento. */
export async function applyStripeEvent(p: Platform, event: { id: string; type: string; data: { object: Record<string, unknown> } }): Promise<string | null> {
  if (!(await p.markStripeEvent(event.id))) return null;
  const o = event.data.object;
  if (event.type === "checkout.session.completed") {
    const wsId = (o.client_reference_id as string) ?? (o.metadata as Record<string, string> | undefined)?.workspaceId;
    if (!wsId) return null;
    const plan = ((o.metadata as Record<string, string> | undefined)?.plan ?? "growth") as PlanId;
    await p.setSubscription(wsId, { plan: PLANS[plan] ? plan : "growth", status: "active", trialEndsAt: null,
      billing: { stripeCustomerId: o.customer as string, stripeSubscriptionId: o.subscription as string } }, null, event.type);
    return wsId;
  }
  if (event.type.startsWith("customer.subscription.")) {
    const sub = o as unknown as StripeSub;
    const ws = (sub.metadata?.workspaceId && await p.store.read((d) => d.workspaces.find((w) => w.id === sub.metadata!.workspaceId) ?? null))
      || await p.workspaceByStripe(sub.customer, sub.id);
    if (!ws) return null;
    const price = sub.items?.data?.[0]?.price?.id;
    const plan = (price && planForPrice(price)) || undefined;
    const status = event.type === "customer.subscription.deleted" ? "canceled" : STATUS[sub.status] ?? "past_due";
    await p.setSubscription(ws.id, { status, ...(plan ? { plan } : {}), trialEndsAt: status === "active" ? null : undefined,
      billing: { stripeSubscriptionId: sub.id, stripeCustomerId: sub.customer, currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null } },
    null, event.type);
    return ws.id;
  }
  if (event.type === "invoice.payment_failed") {
    const ws = await p.workspaceByStripe(o.customer as string, (o.subscription as string) ?? null);
    if (!ws) return null;
    await p.setSubscription(ws.id, { status: "past_due" }, null, event.type);
    return ws.id;
  }
  return null;
}
