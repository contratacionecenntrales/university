// Fase 2: páginas por sector y ciudad, formulario de auditoría con consentimiento, referidos y atribución por motor.
import { describe, expect, it } from "vitest";

import { calcDefaults, landingCities, landingPage, landingPath, landingSectors, lostPerMonth, pageCopy, urlSlug } from "@/campaigns/landing";
import { emailBasis } from "@/compliance/rules";
import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import type { OfficeData } from "@/domain/types";
import { InboundFormBody } from "@/lib/schemas";
import { createRng } from "@/lib/sim";
import { engineOf, engineStats } from "@/orchestrator/attribution";
import { economics } from "@/orchestrator/economics";
import { Engine } from "@/orchestrator/engine";
import { handoffItems } from "@/orchestrator/snapshot";

import { checkInvariants } from "./invariants";

const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);
const engine = (mode: "simulation" | "live" = "simulation") =>
  new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(5), mode, clock: () => new Date("2026-12-01T10:00:00Z") });
const form = { company: "Fisio Norte", contact: "Ana", email: "ana@fisionorte.es", phone: "+34 600 000 000", sector: "fisioterapia", city: "Gijón",
  page: "/oficina-virtual/fisioterapia/gijon", consentText: "Acepto que me contacten" };

describe("páginas por sector y ciudad", () => {
  it("una página por sector y municipio, con slugs únicos y legibles", () => {
    const cities = landingCities();
    expect(cities.length).toBeGreaterThan(150);
    expect(new Set(cities.map((c) => c.slug)).size).toBe(cities.length);
    expect(urlSlug("Talavera de la Reina")).toBe("talavera-de-la-reina");
    expect(urlSlug("A Coruña")).toBe("a-coruna");
    const p = landingPage("clinicas-dentales", "gijon")!;
    expect(p.city).toMatchObject({ name: "Gijón", province: "Asturias" });
    expect(landingPath("clinicas-dentales", "gijon")).toBe("/oficina-virtual/clinicas-dentales/gijon");
    expect(landingPage("clinicas-dentales", "narnia")).toBeNull();
    expect(landingPage("unicornios", "gijon")).toBeNull();
    expect(landingSectors()).toHaveLength(12);
  });

  it("el texto habla del sector y la ciudad, sin marcadores sin rellenar", () => {
    const c = pageCopy(landingPage("asesorias", "talavera-de-la-reina")!);
    expect(c.title).toBe("Oficina virtual con IA para gestoría en Talavera de la Reina");
    for (const t of [c.title, c.description, c.hook, c.idea]) expect(t).not.toMatch(/\{\{|\}\}|Asturias/);
    expect(c.objections.length).toBeGreaterThan(0);
  });

  it("calculadora de llamadas perdidas", () => {
    expect(lostPerMonth({ callsPerDay: 20, missedPct: 25, convPct: 20, valueEur: 400 })).toBe(20 * 0.25 * 0.2 * 400 * 22);
    expect(lostPerMonth({ callsPerDay: -5, missedPct: 500, convPct: 20, valueEur: NaN })).toBe(0);
    expect(calcDefaults("clinicas-dentales").valueEur).toBeGreaterThan(0);
    expect(calcDefaults("desconocido").noun).toBe("cliente nuevo");
  });
});

describe("formulario de auditoría", () => {
  it("valida consentimiento, contacto y campo trampa", () => {
    const ok = { company: "Fisio Norte", email: "ana@fisionorte.es", consent: true };
    expect(InboundFormBody.safeParse(ok).success).toBe(true);
    expect(InboundFormBody.safeParse({ ...ok, consent: false }).success).toBe(false);
    expect(InboundFormBody.safeParse({ company: "Fisio Norte", consent: true }).success).toBe(false); // sin email ni teléfono
    expect(InboundFormBody.safeParse({ company: "Fisio Norte", phone: "+34 600 000 000", consent: true }).success).toBe(true);
    expect(InboundFormBody.safeParse({ ...ok, phone: "llámame" }).success).toBe(false);
    expect(InboundFormBody.safeParse({ ...ok, hp: "soy un bot" }).success).toBe(false);
    expect(InboundFormBody.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it("crea un interesado con consentimiento que sí se puede contactar en España (modo real)", async () => {
    const e = engine("live");
    const r = await e.captureInbound(form);
    expect(r).toMatchObject({ created: true, referred: false });
    const d = await read(e);
    const l = d.leads.find((x) => x.id === r.leadId)!;
    expect(l).toMatchObject({ company: "Fisio Norte", source: "lead-magnet", stage: "sourced", email: "ana@fisionorte.es" });
    expect(l.metadata).toMatchObject({ inbound: true, consent: true, engine: "contenido", consentText: "Acepto que me contacten", page: form.page });
    expect(emailBasis(d, l).ok).toBe(true); // dirección personal, pero con consentimiento expreso
    expect(engineOf(l)).toBe("contenido");
    expect(d.counters.money.inbound).toBe(1);
    expect(d.events.some((ev) => ev.message.includes("Nueva solicitud de auditoría: Fisio Norte"))).toBe(true);
  });

  it("si ya existía (o se dio de baja), actualiza ese lead con el consentimiento en lugar de duplicarlo", async () => {
    const e = engine("live");
    const first = await e.captureInbound(form);
    await e.store.mutate((d) => {
      const l = d.leads.find((x) => x.id === first.leadId)!;
      l.stage = "unsubscribed"; d.suppression.push("ana@fisionorte.es");
      l.metadata.legalHold = "x";
    });
    const again = await e.captureInbound({ ...form, email: "ANA@fisionorte.es", message: "Ahora sí me interesa" });
    expect(again).toMatchObject({ leadId: first.leadId, created: false });
    const d = await read(e);
    expect(d.leads.filter((l) => l.email === "ana@fisionorte.es")).toHaveLength(1);
    const l = d.leads.find((x) => x.id === first.leadId)!;
    expect(l.stage).toBe("verified");
    expect(l.metadata.inboundMessage).toBe("Ahora sí me interesa");
    expect(l.metadata.legalHold).toBeUndefined();
    expect(d.suppression).not.toContain("ana@fisionorte.es");
  });

  it("los interesados del formulario llegan a la bandeja sin pasar por el email en frío", async () => {
    const e = engine("live");
    await e.store.mutate((d) => { d.policy.handoff.enabled = true; });
    const { leadId } = await e.captureInbound(form);
    await e.runTicks(6);
    const l = (await read(e)).leads.find((x) => x.id === leadId)!;
    expect(l.touches).toBe(0);
    expect(l.handoff?.status).toBe("ready");
  });
});

describe("referidos", () => {
  it("el cliente ganado recibe su código y quien llega por él entra como referido", async () => {
    const e = engine("live");
    await e.store.mutate((d) => { d.policy.handoff.enabled = true; });
    const { leadId } = await e.captureInbound(form);
    await e.runTicks(6);
    await e.updateHandoff(leadId, { status: "won" }, "titular");
    let d = await read(e);
    const code = d.leads.find((l) => l.id === leadId)!.metadata.referralCode as string;
    expect(code).toMatch(/^[a-z2-9]{10}$/);
    expect(handoffItems(d).find((h) => h.leadId === leadId)!.referralCode).toBe(code);

    const r = await e.captureInbound({ company: "Dental Vecina", email: "info@dentalvecina.es", consentText: "ok", ref: code });
    expect(r.referred).toBe(true);
    d = await read(e);
    const ref = d.leads.find((l) => l.id === r.leadId)!;
    expect(ref).toMatchObject({ source: "referidos" });
    expect(ref.metadata).toMatchObject({ referredBy: leadId, engine: "referido" });
    expect(engineOf(ref)).toBe("referido");
    expect(d.counters.money.referrals).toBe(1);
    // Un código que no existe no rompe nada: entra como contenido
    expect((await e.captureInbound({ company: "Otra", email: "info@otra.es", consentText: "ok", ref: "noexiste1" })).referred).toBe(false);
  });
});

describe("motores de captación", () => {
  it("clasifica cada lead por motor", () => {
    const m = (source: string, metadata: Record<string, string | boolean> = {}) => engineOf({ source, metadata });
    expect(m("clinicas-dentales")).toBe("frio");
    expect(m("lead-magnet")).toBe("contenido");
    expect(m("referidos")).toBe("referido");
    expect(m("meta-lead-ads")).toBe("anuncios");
    expect(m("n8n", { inbound: true })).toBe("contenido");
    expect(m("n8n", { engine: "anuncios" })).toBe("anuncios");
  });

  it("coste por interesado con el gasto declarado y consejo de dónde poner el dinero", async () => {
    const e = engine("simulation");
    await e.runTicks(150);
    await e.setPolicy({ acquisition: { monthlySpendEur: { frio: 300, contenido: 50 } } });
    const d = await read(e);
    checkInvariants(d);
    expect(d.policy.acquisition.monthlySpendEur).toEqual({ frio: 300, contenido: 50 });
    const st = engineStats(d, d.events.at(-1)!.timestamp);
    const frio = st.rows.find((r) => r.engine === "frio")!;
    expect(frio.leads).toBeGreaterThan(0);
    expect(frio.spendEur).toBe(300);
    if (frio.interested > 0) expect(frio.costPerInterested).toBe(Math.round(300 / frio.interested));
    expect(st.rows.find((r) => r.engine === "anuncios")!.costPerInterested).toBeNull();
    expect(st.advice.length).toBeGreaterThan(20);
    // Coherencia del embudo por motor: nadie llega a cliente sin haber sido interesado y visita
    for (const r of st.rows) { expect(r.interested).toBeGreaterThanOrEqual(r.visits); expect(r.visits).toBeGreaterThanOrEqual(r.won); }
    expect(economics(d).engines.rows).toHaveLength(4);
    // El gasto se fusiona: cambiar un motor no borra los demás
    await e.setPolicy({ acquisition: { monthlySpendEur: { anuncios: 200 } } });
    expect((await read(e)).policy.acquisition.monthlySpendEur).toEqual({ frio: 300, contenido: 50, anuncios: 200 });
  });
});
