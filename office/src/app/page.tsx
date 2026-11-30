import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import { PricingCards, SiteFooter, SiteHeader } from "@/components/platform/Marketing";
import { BRAND } from "@/lib/brand";
import { TRIAL_DAYS } from "@/platform/plans";

export const metadata: Metadata = {
  title: `${BRAND.name} · ${BRAND.tagline}`,
  description: "17 agentes de IA que buscan clientes, escriben, llaman, agendan y aprenden. Con aprobación humana, datos aislados y cumplimiento RGPD.",
};

const FEATURES = [
  { icon: "🔎", t: "Captación", d: "Recibe leads de tus fuentes (formularios, directorios, n8n, Apify), los limpia, verifica y puntúa con tu cliente ideal." },
  { icon: "✉", t: "Outreach multicanal", d: "Email y WhatsApp personalizados, con tests A/B, control de entregabilidad y bajas automáticas." },
  { icon: "☎", t: "Agente de voz y agenda", d: "Llama a quien acaba de responder, maneja objeciones y reserva la reunión en tu calendario." },
  { icon: "◉", t: "Jarvis, por voz", d: "Pregunta «¿cómo vamos?» o «¿cuál es mi cuello de botella?» y ordena a tu equipo hablando." },
  { icon: "📣", t: "Agencia de Meta Ads", d: "Analiza tus campañas de Facebook e Instagram, propone qué pausar o escalar y prepara campañas nuevas en pausa." },
  { icon: "💰", t: "Modelo de dinero", d: "LTGP:CAC, cuello de botella del embudo, test de ofertas, retención y un informe semanal automático." },
];

const STEPS = [
  { n: "1", t: "Conecta tus canales", d: "Email, fuentes de leads, calendario y, si quieres, voz, WhatsApp y Meta Ads. Asistente paso a paso con prueba de conexión." },
  { n: "2", t: "Define tus reglas", d: "Cuota diaria, presupuesto de IA, qué decide la autonomía y qué siempre pasa por ti." },
  { n: "3", t: "Tu equipo trabaja 24/7", d: "Los agentes prospectan, contactan, llaman y agendan; tú apruebas lo importante desde la bandeja de decisiones." },
];

const FAQ = [
  { q: "¿Envía mensajes sin mi permiso?", a: "Solo dentro de las reglas que tú fijas (cuotas, horarios, bajas). Las decisiones de riesgo alto y crítico siempre esperan a una persona, y las campañas de Meta Ads nacen en pausa." },
  { q: "¿Mis datos están separados de los de otras empresas?", a: "Sí. Cada empresa tiene su propio espacio de datos, sus credenciales cifradas y su equipo con roles. Puedes exportar o borrar todo cuando quieras." },
  { q: "¿Qué necesito para empezar?", a: "Tus canales: un webhook de envío (n8n, Make o tu proveedor), una fuente de leads y tu calendario. La IA ya está incluida en el plan." },
  { q: "¿Puedo enseñarlo a mis clientes o a mi equipo antes?", a: "Sí: crea un espacio de demostración con datos simulados. No contacta a nadie y no consume tu plan." },
  { q: "¿Hay permanencia?", a: `No. ${TRIAL_DAYS} días de prueba sin tarjeta y suscripción mensual que puedes cancelar desde la facturación.` },
];

export default function Landing() {
  return (
    <div className="min-h-dvh">
      <SiteHeader />
      <main>
        <section className="mx-auto max-w-6xl px-4 pb-16 pt-14 text-center sm:pt-20">
          <p className="mx-auto mb-4 w-fit rounded-full border border-line bg-panel px-3 py-1 text-xs text-muted">Agentes de IA para equipos comerciales B2B</p>
          <h1 className="mx-auto max-w-3xl text-4xl font-bold leading-tight tracking-tight sm:text-6xl">
            Tu equipo comercial de IA, <span className="text-accent">trabajando mientras duermes</span>
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-muted">
            17 agentes que buscan clientes, escriben, llaman, agendan reuniones y aprenden de cada resultado. Tú decides las reglas y apruebas lo importante.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/signup" className="rounded-xl bg-accent px-6 py-3 font-semibold text-white shadow-lg shadow-accent/20 hover:opacity-90">Empieza gratis {TRIAL_DAYS} días</Link>
            <Link href="/pricing" className="rounded-xl border border-line px-6 py-3 font-semibold hover:bg-panel">Ver precios</Link>
          </div>
          <p className="mt-3 text-xs text-muted">Sin tarjeta · Cancela cuando quieras · Datos en la UE según tu despliegue</p>
          <div className="mx-auto mt-12 max-w-5xl overflow-hidden rounded-2xl border border-line shadow-2xl">
            <Image src="/product/oficina-next.webp" alt="La oficina virtual: agentes trabajando en tiempo real" width={1600} height={1000} priority className="h-auto w-full" />
          </div>
        </section>

        <section id="producto" className="border-y border-line bg-panel/40">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <h2 className="text-center text-3xl font-bold">Todo el embudo, en un solo equipo</h2>
            <p className="mx-auto mt-2 max-w-2xl text-center text-muted">De un lead desconocido a una reunión en tu calendario, sin hojas de cálculo ni herramientas sueltas.</p>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((f) => (
                <div key={f.t} className="rounded-2xl border border-line bg-panel p-5">
                  <div className="text-2xl" aria-hidden>{f.icon}</div>
                  <h3 className="mt-2 font-semibold">{f.t}</h3>
                  <p className="mt-1 text-sm text-muted">{f.d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-16 lg:grid-cols-2">
          <div>
            <h2 className="text-3xl font-bold">Sabes en qué gastas y qué te devuelve</h2>
            <p className="mt-3 text-muted">El panel de negocio calcula cuánto te cuesta conseguir un cliente y cuánto te deja, encuentra el cuello de botella del embudo y te dice qué arreglar primero. Cada semana, Jarvis te manda el informe.</p>
            <ul className="mt-5 space-y-2 text-sm">
              {["LTGP:CAC, caja a 30 días y recuperación del CAC", "Test de oferta por ingreso por oferta, no por tasa de cierre", "Rendimiento por fuente y por sector", "Retención: salud de cada cliente y avisos de riesgo"].map((x) => <li key={x} className="flex gap-2"><span className="text-working">✓</span>{x}</li>)}
            </ul>
          </div>
          <div className="overflow-hidden rounded-2xl border border-line shadow-xl">
            <Image src="/product/negocio.webp" alt="Panel de negocio con economía unitaria y cuello de botella" width={1600} height={1000} className="h-auto w-full" />
          </div>
        </section>

        <section className="border-y border-line bg-panel/40">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <h2 className="text-center text-3xl font-bold">En marcha en una tarde</h2>
            <div className="mt-10 grid gap-4 md:grid-cols-3">
              {STEPS.map((s) => (
                <div key={s.n} className="rounded-2xl border border-line bg-panel p-5">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-accent/20 font-bold text-accent">{s.n}</span>
                  <h3 className="mt-3 font-semibold">{s.t}</h3>
                  <p className="mt-1 text-sm text-muted">{s.d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-16">
          <h2 className="text-center text-3xl font-bold">Control y seguridad de empresa</h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[["Aprobación humana", "Lo arriesgado espera tu decisión; lo crítico nunca se resuelve solo."],
              ["Datos aislados", "Cada empresa en su propio espacio, con roles: propietario, administrador, operador y lectura."],
              ["Credenciales cifradas", "AES-256-GCM. Las claves nunca se muestran completas ni salen en las exportaciones."],
              ["RGPD", "Bajas automáticas, lista de supresión, auditoría de cada acción y exportación o borrado de tus datos."]].map(([t, d]) => (
              <div key={t} className="rounded-2xl border border-line bg-panel p-5"><h3 className="font-semibold">{t}</h3><p className="mt-1 text-sm text-muted">{d}</p></div>
            ))}
          </div>
        </section>

        <section id="precios" className="border-y border-line bg-panel/40">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <h2 className="text-center text-3xl font-bold">Precios claros</h2>
            <p className="mx-auto mb-10 mt-2 max-w-xl text-center text-muted">Menos que un comercial a media jornada. La IA está incluida.</p>
            <PricingCards />
          </div>
        </section>

        <section className="mx-auto max-w-3xl px-4 py-16">
          <h2 className="text-center text-3xl font-bold">Preguntas frecuentes</h2>
          <div className="mt-8 space-y-3">
            {FAQ.map((f) => (
              <details key={f.q} className="rounded-xl border border-line bg-panel p-4">
                <summary className="cursor-pointer font-semibold">{f.q}</summary>
                <p className="mt-2 text-sm text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 pb-20 text-center">
          <div className="rounded-3xl border border-accent/40 bg-accent/10 px-6 py-12">
            <h2 className="text-3xl font-bold">Pon a trabajar a tu equipo de IA hoy</h2>
            <p className="mt-2 text-muted">{TRIAL_DAYS} días de prueba. Sin tarjeta.</p>
            <Link href="/signup" className="mt-6 inline-block rounded-xl bg-accent px-6 py-3 font-semibold text-white hover:opacity-90">Crear mi cuenta</Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
