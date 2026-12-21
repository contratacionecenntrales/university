import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { calcDefaults, landingCities, landingPage, landingPath, pageCopy } from "@/campaigns/landing";
import { AuditForm } from "@/components/platform/AuditForm";
import { SiteFooter, SiteHeader } from "@/components/platform/Marketing";
import { BRAND } from "@/lib/brand";
import { consentText } from "@/lib/consent";
import { siteFormOwner } from "@/platform/public-form";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ sector: string; ciudad: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { sector, ciudad } = await params;
  const p = landingPage(sector, ciudad);
  if (!p) return { title: BRAND.name };
  const c = pageCopy(p);
  return { title: `${c.title} · ${BRAND.name}`, description: c.description, alternates: { canonical: landingPath(sector, ciudad) } };
}

export default async function SectorCityPage({ params }: Params) {
  const { sector, ciudad } = await params;
  const p = landingPage(sector, ciudad);
  if (!p) notFound();
  const c = pageCopy(p);
  const owner = await siteFormOwner();
  // Enlaces internos: el mismo sector en otras ciudades de la provincia y otros sectores en esta ciudad
  const nearby = landingCities().filter((x) => x.province === p.city.province && x.slug !== p.city.slug).slice(0, 8);
  return (
    <div className="min-h-dvh">
      <SiteHeader />
      <main className="mx-auto grid max-w-6xl gap-10 px-4 py-12 lg:grid-cols-[1fr_420px]">
        <article>
          <p className="text-sm text-muted"><Link href="/oficina-virtual" className="hover:text-fg">Oficina virtual con IA</Link> · {p.city.region}{p.city.province !== p.city.region ? ` · ${p.city.province}` : ""}</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">{c.title}</h1>
          <p className="mt-4 text-lg text-muted">{c.hook}</p>
          <h2 className="mt-8 text-xl font-semibold">Lo que más cuesta hoy a una {p.sector.label} en {p.city.name}</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">{c.pains.map((x) => <li key={x}>{x}</li>)}</ul>
          <h2 className="mt-8 text-xl font-semibold">Qué hace la oficina virtual</h2>
          <p className="mt-2">{c.idea}</p>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-muted">
            <li>Atiende llamadas, WhatsApp y emails 24/7, en español y otros idiomas.</li>
            <li>Da y cambia citas en tu agenda y envía recordatorios.</li>
            <li>Hace el seguimiento de cada presupuesto hasta que hay respuesta.</li>
            <li>Te pasa solo lo que necesita a una persona, con el resumen hecho.</li>
          </ul>
          <h2 className="mt-8 text-xl font-semibold">Preguntas frecuentes</h2>
          <dl className="mt-3 space-y-4">{c.objections.map((o) => (
            <div key={o.q}><dt className="font-medium">«{o.q}»</dt><dd className="mt-1 text-muted">{o.a}</dd></div>
          ))}</dl>
          {nearby.length > 0 && (
            <nav className="mt-10 text-sm text-muted">
              <span>También en {p.city.province}: </span>
              {nearby.map((x, i) => <span key={x.slug}>{i > 0 && " · "}<Link className="hover:text-fg" href={landingPath(p.sector.key, x.slug)}>{x.name}</Link></span>)}
            </nav>
          )}
        </article>
        <aside className="lg:sticky lg:top-20 lg:self-start">
          <AuditForm formKey={owner.key} consentText={consentText(owner.name)} sector={p.sector.label} city={p.city.name}
            page={landingPath(p.sector.key, p.city.slug)} calc={calcDefaults(p.sector.key)} />
        </aside>
      </main>
      <SiteFooter />
    </div>
  );
}
