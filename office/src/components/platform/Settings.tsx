"use client";

import { useCallback, useEffect, useState } from "react";

import type { ConnectorStatus } from "@/domain/types";
import { PLANS } from "@/platform/plans";
import type { Me } from "@/platform/server";
import { ROLE_LABEL, type Role } from "@/platform/types";

import { Button, inputCls } from "../ui";

import { postJson } from "./PlatformBar";

type Tab = "company" | "connections" | "team" | "billing" | "security";
const TABS: { id: Tab; label: string; perm: string }[] = [
  { id: "company", label: "Empresa", perm: "configure" },
  { id: "connections", label: "Conexiones", perm: "configure" },
  { id: "team", label: "Equipo", perm: "configure" },
  { id: "billing", label: "Facturación", perm: "billing" },
  { id: "security", label: "Seguridad", perm: "configure" },
];

export function Settings({ me, initialTab }: { me: Me; initialTab?: string }) {
  const w = me.current!;
  const allowed = TABS.filter((t) => w.permissions.includes(t.perm));
  const [tab, setTab] = useState<Tab>((allowed.find((t) => t.id === initialTab)?.id ?? allowed[0]?.id ?? "company") as Tab);
  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-semibold">Ajustes · {w.name}</h1>
      <p className="text-sm text-muted">{w.kind === "demo" ? "Espacio de demostración (simulado)" : `Empresa real · plan ${w.planInfo.name}`} · tu rol: {ROLE_LABEL[w.role]}</p>
      <div role="tablist" className="mt-6 flex flex-wrap gap-1 border-b border-line">
        {allowed.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === t.id ? "border-accent text-accent" : "border-transparent text-muted hover:text-fg"}`}>{t.label}</button>
        ))}
      </div>
      <div className="mt-6">
        {tab === "company" && <><CampaignCard me={me} /><InboundCard /><ComplianceCard /><CompanyTab me={me} /></>}
        {tab === "connections" && <ConnectionsTab me={me} />}
        {tab === "team" && <TeamTab me={me} />}
        {tab === "billing" && <BillingTab me={me} />}
        {tab === "security" && <SecurityTab me={me} />}
      </div>
    </main>
  );
}

function Card({ title, children, desc }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="mb-5 rounded-2xl border border-line bg-panel p-5">
      <h2 className="font-semibold">{title}</h2>
      {desc && <p className="mt-1 text-sm text-muted">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Notice({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <p role={msg.ok ? "status" : "alert"} className={`mt-3 text-sm ${msg.ok ? "text-working" : "text-paused"}`}>{msg.text}</p>;
}

// ------------------------------------------------------------------ campaña

interface CampaignInfo { id: string; name: string; region: string; sectors: string[]; municipalities: number; steps: number;
  offer: { name: string; promise: string; cta: string }; signature: string; readyCriteria: string[] }
interface CampaignCatalog { presets: CampaignInfo[]; regions: { key: string; label: string; municipalities: number }[]; sectors: { key: string; label: string }[] }

function CampaignCard({ me }: { me: Me }) {
  const w = me.current!;
  const [cat, setCat] = useState<CampaignCatalog | null>(null);
  const [active, setActive] = useState<{ id: string; name: string } | null>(null);
  const [regions, setRegions] = useState<string[]>([]);
  const [sectors, setSectors] = useState<string[]>([]);
  const [signature, setSignature] = useState("");
  const [cap, setCap] = useState(Math.min(40, w.kind === "live" ? w.planInfo.maxDailySends : 40));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch("/api/workspace/campaign", { cache: "no-store" }).then((r) => r.json()).then((c: CampaignCatalog) => {
      if (!Array.isArray(c?.presets)) return;
      setCat(c); setSignature((x) => x || c.presets[0]?.signature || "");
      setSectors(c.sectors.map((s) => s.key));
    });
    void fetch("/api/state", { cache: "no-store" }).then((r) => r.json()).then((st: { campaign?: { id: string; name: string } | null }) => setActive(st.campaign ?? null));
  }, []);
  if (!cat) return null;
  const base = cat.presets.find((p) => p.id === "espana") ?? cat.presets[0]!;
  const toggle = (list: string[], set: (x: string[]) => void, k: string) => set(list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const munis = regions.length ? cat.regions.filter((r) => regions.includes(r.key)).reduce((n, r) => n + r.municipalities, 0) : cat.regions.reduce((n, r) => n + r.municipalities, 0);
  const where = !regions.length ? "toda España" : regions.length <= 3 ? cat.regions.filter((r) => regions.includes(r.key)).map((r) => r.label).join(", ") : `${regions.length} comunidades`;
  const apply = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await postJson<{ campaign: { id: string; name: string } }>("/api/workspace/campaign", "POST", { preset: "espana", regions, sectors, signature, dailySendCap: cap });
      setActive(r.campaign);
      setMsg({ ok: true, text: `Campaña aplicada en ${where}. Los agentes empiezan a buscar empresas y a escribirles; solo te pasarán los interesados reales (botón 🔥 Interesados en la oficina).` });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  const chip = (on: boolean) => `rounded-full border px-2.5 py-1 text-xs ${on ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:text-fg"}`;
  return (
    <Card title="Campaña: oficinas virtuales con IA" desc={`Elige dónde y a qué sectores. Secuencia de ${base.steps} emails; tú solo recibes a los interesados listos para llamar y visitar.`}>
      <div className="space-y-3 text-sm" data-testid="campaign-card">
        {active && <p className="rounded-lg border border-working/40 bg-working/10 p-2 text-working">● Activa: {active.name}. Puedes volver a aplicarla para cambiar zonas, sectores, firma o volumen.</p>}
        <p><b>Oferta:</b> {base.offer.name}. {base.offer.promise}</p>
        <fieldset className="space-y-1.5"><legend className="mb-1">Dónde: <b>{where}</b> · {munis} municipios {regions.length > 0 && <button className="ml-2 text-xs text-accent underline" onClick={() => setRegions([])}>toda España</button>}</legend>
          <div className="flex flex-wrap gap-1.5">{cat.regions.map((r) => (
            <button key={r.key} type="button" aria-pressed={regions.includes(r.key)} className={chip(regions.includes(r.key))} onClick={() => toggle(regions, setRegions, r.key)}>{r.label}</button>
          ))}</div>
        </fieldset>
        <fieldset className="space-y-1.5"><legend className="mb-1">Sectores: <b>{sectors.length}</b> de {cat.sectors.length}</legend>
          <div className="flex flex-wrap gap-1.5">{cat.sectors.map((s) => (
            <button key={s.key} type="button" aria-pressed={sectors.includes(s.key)} className={chip(sectors.includes(s.key))} onClick={() => toggle(sectors, setSectors, s.key)}>{s.label}</button>
          ))}</div>
        </fieldset>
        <p className="text-muted"><b className="text-fg">Te paso un lead cuando:</b> {base.readyCriteria.join(" · ")}.</p>
        <label className="block space-y-1"><span>Tu firma (obligatorio identificarte: nombre, empresa y teléfono)</span>
          <textarea aria-label="Firma de la campaña" className={`${inputCls} h-20 font-mono text-xs`} value={signature} onChange={(e) => setSignature(e.target.value)} /></label>
        <label className="block space-y-1"><span>Emails al día: <b>{cap}</b> (empieza bajo con un dominio nuevo y sube poco a poco)</span>
          <input type="range" min={10} max={w.kind === "live" ? w.planInfo.maxDailySends : 200} step={5} value={cap} onChange={(e) => setCap(Number(e.target.value))} className="w-full" /></label>
        <Button variant="primary" disabled={busy || !sectors.length || signature.includes("[Tu nombre]") || signature.trim().length < 10} onClick={() => void apply()}>{busy ? "Aplicando…" : active ? "Volver a aplicar" : "Aplicar campaña"}</Button>
        {signature.includes("[Tu nombre]") && <p className="text-xs text-needs">Sustituye los marcadores de la firma por tus datos reales.</p>}
        {!sectors.length && <p className="text-xs text-needs">Elige al menos un sector.</p>}
        <Notice msg={msg} />
      </div>
    </Card>
  );
}

interface ComplianceInfo { rules: { country: string; label: string; coldEmail: string; law: string; note: string }[];
  compliance: { country: string; coldEmailAck: Record<string, { by: string; at: string }> } }

/** Captación entrante: formulario de auditoría del espacio (web, anuncios, referidos) y páginas por sector y ciudad. */
function InboundCard() {
  const [info, setInfo] = useState<{ key: string; formPath: string; live: boolean; sitePages: boolean } | null>(null);
  const [copied, setCopied] = useState("");
  useEffect(() => { void fetch("/api/workspace/inbound", { cache: "no-store" }).then((r) => r.json()).then((x) => { if (x?.key) setInfo(x); }); }, []);
  if (!info) return null;
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const url = `${origin}${info.formPath}`;
  const embed = `<iframe src="${url}" style="width:100%;min-height:760px;border:0" title="Auditoría gratuita"></iframe>`;
  const copy = (t: string, what: string) => { void navigator.clipboard?.writeText(t); setCopied(what); };
  return (
    <Card title="Captación entrante" desc="Quien rellena el formulario pide que le contactes: llega como interesado con su consentimiento guardado (vale en España y en toda la UE).">
      <div className="space-y-3 text-sm" data-testid="inbound-card">
        {!info.live && <p className="text-muted">Es un espacio de demostración: el formulario solo funciona en espacios reales.</p>}
        <div>
          <p className="text-xs font-semibold uppercase text-muted">Tu formulario de auditoría gratuita</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <a className="break-all text-accent underline" href={info.formPath} target="_blank" rel="noreferrer" data-testid="form-url">{url}</a>
            <Button onClick={() => copy(url, "enlace")}>Copiar enlace</Button>
            <Button onClick={() => copy(embed, "código")}>Copiar código para tu web</Button>
          </div>
          {copied && <p className="mt-1 text-xs text-working">Copiado el {copied}.</p>}
        </div>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>Ponlo en tu web, en la firma del email, en tus anuncios y en Google Business.</li>
          <li>Cada cliente ganado tiene su enlace de recomendación (en 🔥 Interesados → Ganado): quien llega por él viene como referido.</li>
          <li>{info.sitePages
            ? <>Las páginas por sector y ciudad (<a className="underline" href="/oficina-virtual" target="_blank" rel="noreferrer">/oficina-virtual</a>) envían sus solicitudes a este espacio.</>
            : <>Las páginas por sector y ciudad de <a className="underline" href="/oficina-virtual" target="_blank" rel="noreferrer">/oficina-virtual</a> envían a la clave de PUBLIC_FORM_KEY del servidor (pon esta clave para recibirlas aquí: <code>{info.key}</code>).</>}</li>
        </ul>
      </div>
    </Card>
  );
}

/** Base legal del email en frío por país: en España hace falta autorizarlo expresamente (y se registra quién). */
function ComplianceCard() {
  const [info, setInfo] = useState<ComplianceInfo | null>(null);
  const [phrase, setPhrase] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => void fetch("/api/workspace/compliance", { cache: "no-store" }).then((r) => r.json()).then((x: ComplianceInfo) => { if (x?.rules) setInfo(x); });
  useEffect(load, []);
  if (!info) return null;
  const c = info.compliance.country;
  const rule = info.rules.find((r) => r.country === c);
  const ack = info.compliance.coldEmailAck[c];
  const set = async (on: boolean) => {
    setMsg(null);
    try {
      await postJson("/api/workspace/compliance", "POST", { country: c, coldEmailAck: on, ...(on ? { confirm: phrase } : {}) });
      setPhrase(""); load();
      setMsg({ ok: true, text: on ? "Autorizado. Los agentes escribirán solo a direcciones genéricas de empresa (info@, contacto@…), siempre con tu firma y la baja." : "Desactivado. Solo se escribirá a quien ya tenga relación contigo (respondió, pidió información o es cliente)." });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return (
    <Card title={`Ley aplicable: ${rule?.label ?? c}`} desc="Antes de cada email o llamada, los agentes comprueban la base legal del país del destinatario. Solo se aplica en modo real.">
      <div className="space-y-3 text-sm" data-testid="compliance-card">
        {rule && <p><b>{rule.law}.</b> {rule.note}</p>}
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>Siempre se puede escribir a quien ya tiene relación: respondió, pidió información, vino por la web o es cliente.</li>
          <li>Las llamadas con voz de IA nunca se hacen en frío: solo a quien ya tiene relación, y siempre avisando de que es una IA.</li>
          <li>Sin autorización, los leads sin relación se quedan retenidos con el motivo (no se les escribe). Úsalos para anuncios, contenido o visita.</li>
        </ul>
        {rule?.coldEmail === "consent" && (ack ? (
          <div className="space-y-2 rounded-lg border border-needs/40 bg-needs/10 p-3">
            <p>⚠️ Email en frío autorizado por <b>{ack.by}</b> el {new Date(ack.at).toLocaleDateString("es-ES")}, bajo su responsabilidad. Solo a direcciones genéricas de empresa.</p>
            <Button onClick={() => void set(false)}>Retirar la autorización</Button>
          </div>
        ) : (
          <div className="space-y-2 rounded-lg border border-line p-3">
            <p>Si, tras consultarlo con un abogado, decides escribir en frío a empresas, escribe <b>ASUMO LA RESPONSABILIDAD</b>. Queda registrado quién y cuándo lo autorizó.</p>
            <input aria-label="Frase de confirmación" className={inputCls} value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="ASUMO LA RESPONSABILIDAD" />
            <Button variant="danger" disabled={phrase.trim().toUpperCase() !== "ASUMO LA RESPONSABILIDAD"} onClick={() => void set(true)}>Autorizar email en frío en {rule.label}</Button>
          </div>
        ))}
        <Notice msg={msg} />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ empresa

function CompanyTab({ me }: { me: Me }) {
  const w = me.current!;
  const [name, setName] = useState(w.name);
  const [sector, setSector] = useState(w.profile.sector ?? "");
  const [website, setWebsite] = useState(w.profile.website ?? "");
  const [sources, setSources] = useState((w.profile.leadSources ?? []).join(", "));
  const [weekly, setWeekly] = useState(w.profile.weeklyEmail !== false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setMsg(null);
    try {
      await postJson("/api/workspace", "PATCH", { name, profile: { sector, website, weeklyEmail: weekly, leadSources: sources.split(",").map((s) => s.trim()).filter(Boolean) } });
      setMsg({ ok: true, text: "Guardado" });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return (
    <Card title="Datos de la empresa" desc="Se usan para personalizar el trabajo de los agentes y los informes.">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1 text-sm"><span>Nombre del espacio</span><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="space-y-1 text-sm"><span>Sector</span><input className={inputCls} value={sector} onChange={(e) => setSector(e.target.value)} placeholder="Clínicas dentales" /></label>
        <label className="space-y-1 text-sm"><span>Web</span><input className={inputCls} value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" /></label>
        <label className="space-y-1 text-sm"><span>Fuentes de leads (separadas por comas)</span><input className={inputCls} value={sources} onChange={(e) => setSources(e.target.value)} placeholder="google-places, formulario-web" />
          <span className="block text-xs text-muted">El Prospector pide leads de cada fuente a tu webhook de fuentes.</span></label>
      </div>
      {w.kind === "live" && <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={weekly} onChange={(e) => setWeekly(e.target.checked)} /> Enviar el informe semanal por email a los propietarios</label>}
      <div className="mt-4"><Button variant="primary" onClick={() => void save()}>Guardar</Button></div>
      <Notice msg={msg} />
    </Card>
  );
}

// ------------------------------------------------------------------ conexiones

interface ConnData {
  kind: "live" | "demo";
  metaAdsServiceProvided?: boolean;
  values: Record<string, unknown>;
  statuses: ConnectorStatus[];
  inbound: { secret: string; events: string; leads: string };
}

const CONN_FIELDS: { id: string; status: string; label: string; field: string; help: string; channel?: "whatsapp" | "voice" }[] = [
  { id: "leads", status: "leads", label: "Fuentes de leads", field: "leadsWebhookUrl", help: "Webhook que devuelve leads: recibe {source, max} y responde {leads: [...]}." },
  { id: "email", status: "email", label: "Email", field: "emailWebhookUrl", help: "Envía el email (n8n + SMTP, Resend, Brevo...). Recibe {to, subject, body, leadId}." },
  { id: "calendar", status: "calendar", label: "Calendario", field: "calendarWebhookUrl", help: "Reserva la reunión (Cal.com, Google Calendar vía n8n). Responde {booked, slot}." },
  { id: "enrichment", status: "enrichment", label: "Enriquecimiento", field: "enrichWebhookUrl", help: "Completa contacto, email y teléfono a partir de la empresa (Apollo, Hunter...)." },
  { id: "whatsapp", status: "whatsapp", label: "WhatsApp", field: "whatsappWebhookUrl", help: "Envío por WhatsApp Business API.", channel: "whatsapp" },
  { id: "voice", status: "voice", label: "Voz / telefonía", field: "voiceWebhookUrl", help: "Llamadas con Vapi, Retell, Bland o Twilio. El resultado vuelve al webhook de eventos.", channel: "voice" },
  { id: "crm", status: "crm", label: "CRM", field: "crmWebhookUrl", help: "Opcional: recibe reuniones, ganados, perdidos y bajas." },
];

function StatusBadge({ s }: { s?: ConnectorStatus }) {
  if (!s) return null;
  const cls = s.mode === "live" ? "border-working/50 text-working" : s.mode === "off" ? "border-paused/50 text-paused" : "border-line text-muted";
  return <span className={`rounded-full border px-2 py-0.5 text-xs ${cls}`}>{s.mode === "live" ? "● Conectado" : s.mode === "off" ? "○ Sin conectar" : "Simulado"}</span>;
}

function ConnectionsTab({ me }: { me: Me }) {
  const w = me.current!;
  const [data, setData] = useState<ConnData | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tests, setTests] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch("/api/workspace/connections", { cache: "no-store" });
    const d = (await r.json()) as ConnData;
    setData(d);
    const f: Record<string, string> = {};
    for (const [k, v] of Object.entries(d.values)) f[k] = k === "metaAccount" && v ? JSON.stringify(v, null, 2) : String(v ?? "");
    setForm(f);
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!data) return <p className="text-sm text-muted">Cargando…</p>;
  const st = (id: string) => data.statuses.find((s) => s.id === id);
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const payload: Record<string, unknown> = {};
      for (const k of [...CONN_FIELDS.map((c) => c.field), "anthropicApiKey", "outboundToken", "metaAdsServiceUrl", "metaAdsServiceKey", "metaAccessToken"]) payload[k] = form[k] ?? "";
      payload.metaAccount = form.metaAccount?.trim() ? form.metaAccount : null;
      const r = await postJson<{ statuses: ConnectorStatus[] }>("/api/workspace/connections", "PUT", payload);
      setData({ ...data, statuses: r.statuses });
      setMsg({ ok: true, text: "Conexiones guardadas. Los agentes ya usan los canales conectados." });
      await load();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  const test = async (connector: string) => {
    setTests((t) => ({ ...t, [connector]: "Probando…" }));
    const r = await postJson<{ ok: boolean; ms?: number; error?: string }>("/api/workspace/connections/test", "POST", { connector }).catch((e) => ({ ok: false, error: (e as Error).message }));
    setTests((t) => ({ ...t, [connector]: r.ok ? `✓ Responde (${"ms" in r ? r.ms : "?"} ms)` : `✕ ${r.error}` }));
  };
  const rotate = async () => {
    if (!confirm("El secreto actual dejará de funcionar inmediatamente. ¿Continuar?")) return;
    const r = await postJson<{ secret: string }>("/api/workspace/webhook-secret", "POST");
    setData({ ...data, inbound: { ...data.inbound, secret: r.secret } });
  };

  if (data.kind === "demo") {
    return <Card title="Conexiones" desc="Este es un espacio de demostración: todos los canales están simulados y no se contacta a nadie. Para conectar tus canales reales, crea una empresa real desde el selector de espacios.">
      <ul className="grid gap-2 sm:grid-cols-2">{data.statuses.map((s) => <li key={s.id} className="flex justify-between rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm"><span>{s.label}</span><StatusBadge s={s} /></li>)}</ul>
    </Card>;
  }
  return (
    <>
      <Card title="Canales salientes" desc="Cada canal se conecta con un webhook (n8n, Make, Zapier o tu propio servicio). Lo que no conectes queda en espera: en una empresa real nunca se simula nada.">
        <div className="space-y-4">
          {CONN_FIELDS.map((c) => {
            const blocked = c.channel && !w.planInfo.channels[c.channel];
            return (
              <div key={c.id} className="rounded-xl border border-line bg-panel-2 p-3" data-connector={c.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">{c.label}</span>
                  <span className="flex items-center gap-2"><StatusBadge s={st(c.status)} />{tests[c.id] && <span className="text-xs text-muted">{tests[c.id]}</span>}</span>
                </div>
                <p className="mt-1 text-xs text-muted">{blocked ? `No incluido en el plan ${w.planInfo.name}.` : c.help}</p>
                <div className="mt-2 flex gap-2">
                  <input aria-label={`URL de ${c.label}`} className={inputCls} value={form[c.field] ?? ""} onChange={(e) => set(c.field, e.target.value)} placeholder="https://n8n.labs24k.com/webhook/…" disabled={!!blocked} />
                  <Button onClick={() => void test(c.id)} disabled={!form[c.field]}>Probar</Button>
                </div>
              </div>
            );
          })}
          <label className="block space-y-1 text-sm"><span>Token de salida (opcional)</span>
            <input className={inputCls} value={form.outboundToken ?? ""} onChange={(e) => set("outboundToken", e.target.value)} placeholder="Se envía como Authorization: Bearer … a tus webhooks" />
          </label>
        </div>
      </Card>

      <Card title="Inteligencia artificial" desc={w.planInfo.aiIncluded ? "La IA está incluida en tu plan. Si lo prefieres, usa tu propia clave de Claude." : "Tu plan no incluye IA: añade tu clave de Claude."}>
        <div className="flex flex-wrap items-center gap-2"><StatusBadge s={st("llm")} />{tests.llm && <span className="text-xs text-muted">{tests.llm}</span>}</div>
        <div className="mt-2 flex gap-2">
          <input aria-label="Clave de Claude" className={inputCls} value={form.anthropicApiKey ?? ""} onChange={(e) => set("anthropicApiKey", e.target.value)} placeholder="sk-ant-… (opcional)" />
          <Button onClick={() => void test("llm")}>Probar</Button>
        </div>
      </Card>

      <Card title="Meta Ads" desc={w.planInfo.channels.metaAds ? "Servicio de la agencia de Meta Ads + la cuenta publicitaria y el token de tu empresa. Las campañas se crean siempre en pausa y tras tu aprobación." : `No incluido en el plan ${w.planInfo.name}.`}>
        <div className="flex flex-wrap items-center gap-2"><StatusBadge s={st("metaads")} />{tests.metaads && <span className="text-xs text-muted">{tests.metaads}</span>}</div>
        <fieldset disabled={!w.planInfo.channels.metaAds} className="mt-3 grid gap-3 sm:grid-cols-2">
          {data.metaAdsServiceProvided
            ? <p className="text-xs text-muted sm:col-span-2">El servicio de análisis y creación de campañas lo pone la plataforma: solo necesitas tu token y tu cuenta publicitaria.</p>
            : <>
              <label className="space-y-1 text-sm"><span>URL del servicio</span><input className={inputCls} value={form.metaAdsServiceUrl ?? ""} onChange={(e) => set("metaAdsServiceUrl", e.target.value)} placeholder="https://agencia.labs24k.com" /></label>
              <label className="space-y-1 text-sm"><span>Clave del servicio</span><input className={inputCls} value={form.metaAdsServiceKey ?? ""} onChange={(e) => set("metaAdsServiceKey", e.target.value)} /></label>
            </>}
          <label className="space-y-1 text-sm sm:col-span-2"><span>Token de Meta (usuario del sistema)</span><input className={inputCls} value={form.metaAccessToken ?? ""} onChange={(e) => set("metaAccessToken", e.target.value)} placeholder="ads_read (+ ads_management para crear en pausa)" /></label>
          <label className="space-y-1 text-sm sm:col-span-2"><span>Cuenta publicitaria (JSON)</span>
            <textarea className={`${inputCls} h-32 font-mono text-xs`} value={form.metaAccount ?? ""} onChange={(e) => set("metaAccount", e.target.value)}
              placeholder='{"ad_account_id": "act_123", "currency": "EUR", "page_id": "…", "pixel_id": "…", "lead_gen_form_id": "…", "kpi": {"type": "CPA", "target_cpa": 30}, "budget": {"max_daily_account": 200}}' />
          </label>
          <div><Button onClick={() => void test("metaads")} disabled={!data.metaAdsServiceProvided && !form.metaAdsServiceUrl}>Probar conexión</Button></div>
        </fieldset>
      </Card>

      <div className="sticky bottom-4 z-10 flex items-center gap-3 rounded-2xl border border-line bg-panel/95 p-3 shadow-xl backdrop-blur">
        <Button variant="primary" onClick={() => void save()} disabled={busy}>{busy ? "Guardando…" : "Guardar conexiones"}</Button>
        <span className="text-xs text-muted">Los secretos se guardan cifrados y solo se muestran sus últimos caracteres.</span>
      </div>
      <Notice msg={msg} />

      <Card title="Webhooks entrantes" desc="Envía aquí los resultados de tus canales (respuestas, rebotes, bajas, llamadas, reuniones, cobros) y los leads nuevos. Cabecera obligatoria: x-webhook-secret.">
        <dl className="space-y-2 text-sm">
          <div><dt className="text-muted">Eventos</dt><dd className="break-all font-mono text-xs" data-testid="inbound-events">{data.inbound.events}</dd></div>
          <div><dt className="text-muted">Leads</dt><dd className="break-all font-mono text-xs">{data.inbound.leads}</dd></div>
          <div><dt className="text-muted">Secreto</dt><dd className="flex flex-wrap items-center gap-2"><code className="break-all text-xs" data-testid="inbound-secret">{data.inbound.secret}</code><Button onClick={() => void rotate()}>Generar otro</Button></dd></div>
        </dl>
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ equipo

interface Members {
  members: { userId: string; email: string; name: string; role: Role; lastLoginAt: string | null }[];
  invites: { id: string; email: string; role: Role; expiresAt: string }[];
}

function TeamTab({ me }: { me: Me }) {
  const w = me.current!;
  const [data, setData] = useState<Members | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin" | "viewer">("member");
  const [link, setLink] = useState<string | null>(null);
  const [invited, setInvited] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => setData(await (await fetch("/api/workspace/members", { cache: "no-store" })).json()), []);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    try { await fn(); if (ok) setMsg({ ok: true, text: ok }); await load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  if (!data) return <p className="text-sm text-muted">Cargando…</p>;
  const seats = w.kind === "demo" ? 10 : w.planInfo.seats;
  return (
    <>
      <Card title={`Miembros (${data.members.length + data.invites.length}/${seats})`} desc="Propietario: todo, incluida la facturación · Administrador: ajustes y equipo · Operador: decisiones, Jarvis y órdenes · Solo lectura: ver.">
        <ul className="divide-y divide-line">
          {data.members.map((m) => (
            <li key={m.userId} className="flex flex-wrap items-center gap-3 py-2 text-sm" data-member={m.email}>
              <span className="min-w-0 flex-1"><b>{m.name}</b> <span className="text-muted">{m.email}</span></span>
              <select aria-label={`Rol de ${m.email}`} className="rounded-lg border border-line bg-panel-2 px-2 py-1" value={m.role}
                disabled={m.userId === me.user.id} onChange={(e) => void run(() => postJson("/api/workspace/members", "PATCH", { userId: m.userId, role: e.target.value }), "Rol actualizado")}>
                {(["owner", "admin", "member", "viewer"] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              {m.userId !== me.user.id && <Button variant="danger" onClick={() => confirm(`¿Quitar a ${m.email}?`) && void run(() => postJson("/api/workspace/members", "DELETE", { userId: m.userId }), "Miembro eliminado")}>Quitar</Button>}
            </li>
          ))}
          {data.invites.map((i) => (
            <li key={i.id} className="flex items-center gap-3 py-2 text-sm text-muted">
              <span className="flex-1">{i.email} · invitación pendiente ({ROLE_LABEL[i.role]})</span>
              <Button onClick={() => void run(() => postJson(`/api/workspace/invites/${i.id}`, "DELETE"), "Invitación anulada")}>Anular</Button>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Invitar a alguien" desc="Le enviamos por email un enlace personal de un solo uso, válido 7 días.">
        <div className="flex flex-wrap gap-2">
          <input aria-label="Email de la persona" className={`${inputCls} max-w-xs`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="persona@empresa.com" />
          <select aria-label="Rol" className="rounded-lg border border-line bg-panel-2 px-2" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
            <option value="member">Operador</option><option value="admin">Administrador</option><option value="viewer">Solo lectura</option>
          </select>
          <Button variant="primary" onClick={() => void run(async () => { const r = await postJson<{ inviteUrl: string; emailed: boolean }>("/api/workspace/members", "POST", { email, role }); setLink(r.inviteUrl); setInvited(r.emailed ? email : null); setEmail(""); })}>Invitar</Button>
        </div>
        {link && <div className="mt-3 space-y-1 text-xs">
          <p>{invited ? `Invitación enviada por email a ${invited}. También puedes compartir el enlace:` : "No se pudo enviar el email: comparte tú este enlace."}</p>
          <p className="break-all rounded-lg border border-accent/40 bg-accent/10 p-2 font-mono" data-testid="invite-link">{link}</p>
        </div>}
        <Notice msg={msg} />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ facturación

interface UsageData { current: { month: string; costUsd: number; sends: number; calls: number; leads: number; meetings: number } | null; limits: { monthlyCostUsd: number | null } }

function BillingTab({ me }: { me: Me }) {
  const w = me.current!;
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [usage, setUsage] = useState<UsageData | null>(null);
  useEffect(() => { void fetch("/api/workspace/usage", { cache: "no-store" }).then((r) => r.json()).then((u: UsageData) => u?.current && setUsage(u)); }, []);
  const go = async (url: string, body?: unknown) => {
    setMsg(null);
    try { location.href = (await postJson<{ url: string }>(url, "POST", body)).url; } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  if (w.kind === "demo") return <Card title="Facturación" desc="Los espacios de demostración son gratuitos e ilimitados." ><span /></Card>;
  const bar = (v: number, max: number | null) => max ? Math.min(100, Math.round((v / max) * 100)) : 0;
  const status = { trialing: "En prueba", active: "Activa", past_due: "Pago pendiente", canceled: "Cancelada" }[w.status];
  return (
    <>
      <Card title="Suscripción">
        <p className="text-sm">Plan <b>{w.planInfo.name}</b> · {w.planInfo.priceEur} €/mes · estado: <b>{status}</b>
          {w.status === "trialing" && w.trialEndsAt && <> · la prueba termina el {new Date(w.trialEndsAt).toLocaleDateString("es-ES")}</>}
          {w.billing.currentPeriodEnd && <> · próxima renovación: {new Date(w.billing.currentPeriodEnd).toLocaleDateString("es-ES")}</>}
        </p>
        {w.billing.stripeCustomerId && <div className="mt-3"><Button onClick={() => void go("/api/billing/portal")}>Gestionar pago y facturas</Button></div>}
        <Notice msg={msg} />
      </Card>
      {usage?.current && (
        <Card title={`Uso de ${new Date(usage.current.month + "-01").toLocaleDateString("es-ES", { month: "long", year: "numeric" })}`} desc="Se reinicia cada mes.">
          <div className="grid gap-3 sm:grid-cols-2" data-testid="usage">
            <div className="text-sm">
              <div className="flex justify-between"><span>IA incluida</span><span className="tabular-nums">{usage.current.costUsd.toFixed(2)} $ {usage.limits.monthlyCostUsd ? `de ${usage.limits.monthlyCostUsd} $` : "(clave propia: sin límite)"}</span></div>
              {usage.limits.monthlyCostUsd ? <div className="mt-1 h-2 rounded-full bg-line"><div className={`h-2 rounded-full ${bar(usage.current.costUsd, usage.limits.monthlyCostUsd) >= 80 ? "bg-needs" : "bg-accent"}`} style={{ width: `${bar(usage.current.costUsd, usage.limits.monthlyCostUsd)}%` }} /></div> : null}
            </div>
            <ul className="grid grid-cols-2 gap-1 text-sm tabular-nums">
              <li>{usage.current.sends} envíos</li><li>{usage.current.calls} llamadas</li>
              <li>{usage.current.leads} leads nuevos</li><li>{usage.current.meetings} reuniones</li>
            </ul>
          </div>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        {Object.values(PLANS).map((p) => (
          <div key={p.id} className={`rounded-2xl border p-5 ${p.id === w.plan ? "border-accent bg-accent/5" : "border-line bg-panel"}`}>
            <h3 className="font-semibold">{p.name}</h3>
            <p className="text-2xl font-bold">{p.priceEur} €<span className="text-sm font-normal text-muted">/mes</span></p>
            <ul className="mt-3 space-y-1 text-sm">{p.highlights.map((h) => <li key={h}>✓ {h}</li>)}</ul>
            <div className="mt-4">
              {p.id === w.plan && w.status === "active"
                ? <span className="text-sm text-working">Tu plan actual</span>
                : <Button variant="primary" onClick={() => void go("/api/billing/checkout", { plan: p.id })}>{w.status === "active" ? "Cambiar a este plan" : "Elegir"}</Button>}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ seguridad

function SecurityTab({ me }: { me: Me }) {
  const w = me.current!;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [audit, setAudit] = useState<{ id: string; at: string; action: string; user: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { void fetch("/api/workspace/audit", { cache: "no-store" }).then((r) => r.json()).then((a) => Array.isArray(a) && setAudit(a)); }, []);
  const changePw = async () => {
    setMsg(null);
    try { await postJson("/api/auth/password", "POST", { current, next }); setMsg({ ok: true, text: "Contraseña cambiada. Se han cerrado tus otras sesiones." }); setCurrent(""); setNext(""); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const del = async () => {
    try { await postJson("/api/workspace", "DELETE", { confirmName }); location.href = "/app"; }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return (
    <>
      <Card title="Tu cuenta" desc="Contraseña, verificación en dos pasos y sesiones abiertas.">
        <a className="text-sm font-semibold text-accent underline" href="/app/account">Ir a Mi cuenta</a>
      </Card>
      <Card title="Auditoría" desc="Quién hizo qué en este espacio.">
        <ul className="max-h-80 space-y-1 overflow-auto text-xs">
          {audit.map((a) => <li key={a.id} className="flex gap-3"><span className="w-36 shrink-0 text-muted">{new Date(a.at).toLocaleString("es-ES")}</span><span className="w-48 shrink-0 truncate">{a.user}</span><span>{a.action}</span></li>)}
          {!audit.length && <li className="text-muted">Sin actividad todavía.</li>}
        </ul>
      </Card>
      {w.role === "owner" && (
        <Card title="Datos" desc="Exporta todos los datos del espacio (RGPD) o elimínalo de forma irreversible.">
          <a className="inline-block rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-panel-2" href="/api/workspace/export">Exportar datos (JSON)</a>
          <div className="mt-4 rounded-xl border border-paused/40 bg-paused/5 p-3">
            <p className="text-sm">Para eliminar el espacio escribe su nombre: <b>{w.name}</b></p>
            <div className="mt-2 flex gap-2"><input aria-label="Nombre para confirmar" className={`${inputCls} max-w-xs`} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
              <Button variant="danger" disabled={confirmName !== w.name} onClick={() => void del()}>Eliminar espacio</Button></div>
          </div>
        </Card>
      )}
    </>
  );
}
