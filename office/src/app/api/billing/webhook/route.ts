import { NextResponse } from "next/server";

import { getEngines } from "@/platform/engines";
import { emailOrigin, notify } from "@/platform/notify";
import { getPlatform } from "@/platform/service";
import { applyStripeEvent, verifyStripeSignature } from "@/platform/stripe";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Webhook de Stripe: firma obligatoria (STRIPE_WEBHOOK_SECRET). */
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook de facturación no configurado" }, { status: 503 });
  const payload = await req.text();
  if (!verifyStripeSignature(payload, req.headers.get("stripe-signature"), secret)) {
    return NextResponse.json({ error: "Firma no válida" }, { status: 400 });
  }
  try {
    const event = JSON.parse(payload) as Parameters<typeof applyStripeEvent>[1];
    const wsId = await applyStripeEvent(getPlatform(), event);
    if (wsId) await getEngines().refresh(wsId);
    if (wsId && event.type === "invoice.payment_failed") {
      try { await notify.paymentFailed(getPlatform(), wsId, emailOrigin(req)); } catch (e) { console.error("[email] aviso de pago fallido no enviado:", (e as Error).message); }
    }
    return NextResponse.json({ received: true });
  } catch (e) {
    console.error("[stripe] error procesando evento", e);
    return NextResponse.json({ error: "Error procesando el evento" }, { status: 500 }); // Stripe reintentará
  }
}
