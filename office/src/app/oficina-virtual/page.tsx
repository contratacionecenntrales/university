import type { Metadata } from "next";
import Link from "next/link";

import { landingCities, landingPath, landingSectors } from "@/campaigns/landing";
import { SiteFooter, SiteHeader } from "@/components/platform/Marketing";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = {
  title: `Oficina virtual con IA para empresas en España · ${BRAND.name}`,
  description: "Atención de llamadas, citas y presupuestos 24/7 por sector y ciudad. Calcula lo que pierdes por llamadas sin atender y pide una auditoría gratuita.",
};

export default function LandingIndex() {
  const cities = landingCities();
  const byRegion = new Map<string, typeof cities>();
  for (const c of cities) byRegion.set(c.region, [...(byRegion.get(c.region) ?? []), c]);
  return (
    <div className="min-h-dvh">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-4 py-12">
        <h1 className="text-3xl font-bold sm:text-4xl">Oficina virtual con IA para tu sector y tu ciudad</h1>
        <p className="mt-3 max-w-2xl text-muted">Elige tu sector y tu ciudad: verás cuánto se pierde por llamadas sin atender y podrás pedir una auditoría gratuita.</p>
        {landingSectors().map((s) => (
          <section key={s.key} className="mt-10">
            <h2 className="text-xl font-semibold first-letter:uppercase">{s.label}</h2>
            {[...byRegion.entries()].map(([region, list]) => (
              <p key={region} className="mt-2 text-sm text-muted"><span className="font-medium text-fg">{region}: </span>
                {list.map((c, i) => <span key={c.slug}>{i > 0 && " · "}<Link className="hover:text-fg" href={landingPath(s.key, c.slug)}>{c.name}</Link></span>)}
              </p>
            ))}
          </section>
        ))}
      </main>
      <SiteFooter />
    </div>
  );
}
