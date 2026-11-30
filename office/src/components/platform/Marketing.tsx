import Link from "next/link";

import { BRAND } from "@/lib/brand";
import { PLANS, TRIAL_DAYS } from "@/platform/plans";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line/70 bg-bg/80 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-semibold"><span className="grid h-8 w-8 place-items-center rounded-lg bg-accent/20 text-accent">◆</span>{BRAND.name}</Link>
        <nav className="ml-auto flex items-center gap-1 text-sm">
          <Link href="/#producto" className="hidden rounded-lg px-3 py-1.5 hover:bg-panel sm:inline">Producto</Link>
          <Link href="/pricing" className="rounded-lg px-3 py-1.5 hover:bg-panel">Precios</Link>
          <Link href="/login" className="rounded-lg px-3 py-1.5 hover:bg-panel">Entrar</Link>
          <Link href="/signup" className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-white hover:opacity-90">Prueba gratis</Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-8 text-sm text-muted">
        <span>© {new Date().getFullYear()} {BRAND.company}</span>
        <Link href="/legal/terminos" className="hover:text-fg">Términos</Link>
        <Link href="/legal/privacidad" className="hover:text-fg">Privacidad</Link>
        <a href={`mailto:${BRAND.supportEmail}`} className="hover:text-fg">{BRAND.supportEmail}</a>
      </div>
    </footer>
  );
}

export function PricingCards() {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {Object.values(PLANS).map((p) => {
        const featured = p.id === "growth";
        return (
          <div key={p.id} className={`flex flex-col rounded-2xl border p-6 ${featured ? "border-accent bg-accent/5 shadow-lg shadow-accent/10" : "border-line bg-panel"}`} data-plan={p.id}>
            {featured && <span className="mb-2 w-fit rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-white">El más elegido</span>}
            <h3 className="text-lg font-semibold">{p.name}</h3>
            <p className="text-sm text-muted">{p.tagline}</p>
            <p className="mt-4"><span className="text-4xl font-bold tabular-nums">{p.priceEur} €</span><span className="text-muted"> /mes + IVA</span></p>
            <ul className="mt-4 flex-1 space-y-2 text-sm">
              {p.highlights.map((h) => <li key={h} className="flex gap-2"><span className="text-working">✓</span>{h}</li>)}
            </ul>
            <Link href="/signup" className={`mt-6 rounded-lg px-4 py-2.5 text-center text-sm font-semibold ${featured ? "bg-accent text-white" : "border border-line hover:bg-panel-2"}`}>
              Empezar {TRIAL_DAYS} días gratis
            </Link>
          </div>
        );
      })}
    </div>
  );
}
