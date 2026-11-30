import { BRAND } from "@/lib/brand";

import { SiteFooter, SiteHeader } from "./Marketing";

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh">
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-4 py-14">
        <h1 className="text-3xl font-bold">{title}</h1>
        <p className="mt-2 rounded-lg border border-needs/40 bg-needs/10 p-3 text-sm text-needs">
          Plantilla orientativa: revísala con tu asesor legal y completa los datos de {BRAND.company} antes de publicar.
        </p>
        <div className="mt-8 space-y-4 text-sm leading-relaxed text-muted [&_h2]:mt-6 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-fg">{children}</div>
      </main>
      <SiteFooter />
    </div>
  );
}
