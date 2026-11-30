import type { Metadata } from "next";

import { PricingCards, SiteFooter, SiteHeader } from "@/components/platform/Marketing";
import { BRAND } from "@/lib/brand";
import { TRIAL_DAYS } from "@/platform/plans";

export const metadata: Metadata = { title: `Precios · ${BRAND.name}` };

export default function PricingPage() {
  return (
    <div className="min-h-dvh">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-4 py-16">
        <h1 className="text-center text-4xl font-bold">Precios</h1>
        <p className="mx-auto mb-10 mt-3 max-w-xl text-center text-muted">Todos los planes incluyen {TRIAL_DAYS} días de prueba, la IA, Jarvis por voz, el panel de negocio y espacios de demostración ilimitados.</p>
        <PricingCards />
        <div className="mx-auto mt-12 max-w-3xl rounded-2xl border border-line bg-panel p-6 text-sm text-muted">
          <h2 className="mb-2 text-base font-semibold text-fg">Qué está incluido en todos los planes</h2>
          <p>Espacio de datos propio por empresa, roles de equipo, credenciales cifradas, auditoría, exportación de datos, bandeja de decisiones con aprobación humana, autopiloto con límites y webhooks entrantes firmados. Los costes de tus proveedores (envío de email, telefonía, WhatsApp Business, inversión en Meta) se pagan aparte a cada proveedor.</p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
