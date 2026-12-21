// Fase 1: campaña España por comunidades y sectores, reglas legales por país, bandidos y puntuación que aprende.
import { describe, expect, it } from "vitest";

import { campaignEmail, renderCampaign } from "@/agents/campaign";
import { ALL_REGIONS, buildSpainCampaign, REGIONES, SECTORES_ES } from "@/campaigns/spain";
import { emailBasis, isGenericAddress, ruleFor, voiceBasis } from "@/compliance/rules";
import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import { defaultPolicy } from "@/domain/catalog";
import type { Lead, OfficeData } from "@/domain/types";
import { probBest, thompsonPick } from "@/lib/bandit";
import { blendScore, emptyModel, isReady, MIN_OUTCOMES, predict, train } from "@/lib/learner";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

import { checkInvariants } from "./invariants";

function lead(over: Partial<Lead> = {}): Lead {
  return {
    id: "lead_t", company: "Gestoría Tajo", sector: "gestoría", city: "Talavera de la Reina", contact: "Luis", email: "info@gestoriatajo.es",
    phone: null, stage: "qualified", score: 70, source: "asesorias", touches: 0, history: [], metadata: {}, employees: 8,
    channel: "email", variantId: null, lastTouchTick: null, lastTouchAt: null, lockedBy: null, lockUntilTick: null,
    createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", ...over,
  } as Lead;
}
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);

describe("campaña España", () => {
  it("toda España: 17 comunidades + Ceuta y Melilla, todos los sectores y provincia de cada municipio", () => {
    const c = buildSpainCampaign();
    expect(REGIONES).toHaveLength(19);
    expect(c.id).toBe("espana-oficinas-virtuales:todas:todos");
    expect(c.name).toBe("Oficinas virtuales con IA · España");
    expect(c.country).toBe("ES");
    expect(c.sectors).toHaveLength(SECTORES_ES.length);
    expect(c.municipalities.length).toBeGreaterThan(150);
    expect(new Set(c.municipalities).size).toBe(c.municipalities.length);
    expect(c.provinceOf!["Madrid"]).toBe("Madrid");
    expect(c.provinceOf!["Gijón"]).toBe("Asturias");
    expect(c.provinceOf!["Vigo"]).toBe("Pontevedra");
    const provinces = new Set(Object.values(c.provinceOf!));
    expect(provinces.size).toBe(52); // 50 provincias + Ceuta + Melilla
    for (const s of c.sectors) {
      for (const q of s.queries) expect(q).toMatch(/\{municipio\}.*\{provincia\}/);
      for (const h of s.hooks) expect(h).not.toContain("Asturias");
    }
  });

  it("subconjunto de comunidades y sectores: id estable, nombre y solo sus municipios", () => {
    const c = buildSpainCampaign({ regions: ["madrid", "castilla-la-mancha"], sectors: ["asesorias", "clinicas-dentales"] });
    expect(c.id).toBe("espana-oficinas-virtuales:castilla-la-mancha+madrid:asesorias+clinicas-dentales");
    expect(c.name).toContain("Madrid");
    expect(c.sectors.map((s) => s.key).sort()).toEqual(["asesorias", "clinicas-dentales"]);
    expect(c.municipalities).toContain("Toledo");
    expect(c.municipalities).not.toContain("Barcelona");
    expect(c.provinceOf!["Talavera de la Reina"]).toBe("Toledo");
    // Con más de 3 comunidades se resume el nombre
    expect(buildSpainCampaign({ regions: ALL_REGIONS.slice(0, 5) }).name).toBe("Oficinas virtuales con IA · 5 comunidades");
  });

  it("comunidad o sector desconocido → error 400", () => {
    for (const bad of [{ regions: ["narnia"] }, { sectors: ["unicornios"] }]) {
      try { buildSpainCampaign(bad); expect.unreachable(); }
      catch (e) { expect((e as Error & { status: number }).status).toBe(400); expect((e as Error).name).toBe("PlatformError"); }
    }
  });

  it("los emails hablan de la provincia del lead, no de Asturias", () => {
    const c = { ...buildSpainCampaign({ regions: ["castilla-la-mancha"], sectors: ["asesorias"] }), signature: "Un saludo,\nMarta" };
    const l = lead();
    expect(renderCampaign("Ayudo a negocios de {{provincia}} en {{ciudad}}", l, c)).toBe("Ayudo a negocios de Toledo en Talavera de la Reina");
    const all = c.steps.map((_, i) => campaignEmail(c, i, l).body).join("\n");
    expect(all).not.toContain("Asturias");
    expect(all).toContain("Toledo");
  });

  it("la simulación con la campaña de España mantiene los invariantes", async () => {
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(11), mode: "simulation" });
    await e.applyCampaign(buildSpainCampaign({ regions: ["galicia"] }), { signature: "Un saludo,\nMarta" });
    await e.runTicks(60);
    const d = await read(e);
    checkInvariants(d);
    expect(d.campaign!.country).toBe("ES");
  });
});

describe("reglas legales por país", () => {
  const data = () => ({ policy: defaultPolicy(), campaign: null } as unknown as OfficeData);

  it("direcciones genéricas de empresa", () => {
    for (const ok of ["info@x.es", "Hola@x.es", "contacto@x.com", "administracion@x.es", "recepcion@x.es"]) expect(isGenericAddress(ok)).toBe(true);
    for (const no of ["laura.gomez@x.es", "lgomez@x.es", null, ""]) expect(isGenericAddress(no)).toBe(false);
  });

  it("España exige consentimiento: sin autorización no, con ella solo a genéricas", () => {
    const d = data();
    expect(ruleFor("ES").coldEmail).toBe("consent");
    expect(emailBasis(d, lead()).ok).toBe(false);
    d.policy.compliance.coldEmailAck.ES = { by: "titular", at: "2026-12-01" };
    expect(emailBasis(d, lead()).ok).toBe(true);
    expect(emailBasis(d, lead({ email: "luis.perez@gestoriatajo.es" })).ok).toBe(false);
    // Con relación previa siempre se puede contestar
    expect(emailBasis(data(), lead({ email: "luis.perez@gestoriatajo.es", metadata: { replied: true } })).ok).toBe(true);
  });

  it("Francia/EE. UU. permiten B2B; Reino Unido solo direcciones corporativas; país desconocido = consentimiento", () => {
    const d = data();
    expect(emailBasis(d, lead({ metadata: { country: "FR" }, email: "pierre@x.fr" })).ok).toBe(true);
    expect(emailBasis(d, lead({ metadata: { country: "US" }, email: "john@x.com" })).ok).toBe(true);
    expect(emailBasis(d, lead({ metadata: { country: "GB" }, email: "info@x.co.uk" })).ok).toBe(true);
    expect(emailBasis(d, lead({ metadata: { country: "GB" }, email: "john@x.co.uk" })).ok).toBe(false);
    expect(ruleFor("ZZ").coldEmail).toBe("consent");
  });

  it("llamadas con voz de IA solo con relación previa", () => {
    expect(voiceBasis(lead()).ok).toBe(false);
    expect(voiceBasis(lead({ metadata: { replied: true } })).ok).toBe(true);
    expect(voiceBasis(lead({ metadata: { inbound: true } })).ok).toBe(true);
  });
});

describe("bandido multibrazo", () => {
  it("Thompson manda casi todo a la variante que funciona", () => {
    const rng = createRng(3);
    const arms = [{ id: "a", sent: 200, replies: 4 }, { id: "b", sent: 200, replies: 24 }];
    const picks = Array.from({ length: 500 }, () => thompsonPick(arms, rng).id);
    expect(picks.filter((p) => p === "b").length).toBeGreaterThan(480);
  });

  it("sin datos reparte entre todas", () => {
    const rng = createRng(5);
    const arms = [{ id: "a", sent: 0, replies: 0 }, { id: "b", sent: 0, replies: 0 }, { id: "c", sent: 0, replies: 0 }];
    const counts = new Map<string, number>();
    for (let i = 0; i < 900; i++) { const p = thompsonPick(arms, rng).id; counts.set(p, (counts.get(p) ?? 0) + 1); }
    for (const id of ["a", "b", "c"]) expect(counts.get(id)!).toBeGreaterThan(220);
  });

  it("probBest: suma 1, reproducible y claro con diferencias grandes", () => {
    const arms = [{ sent: 100, replies: 25 }, { sent: 100, replies: 5 }];
    const p = probBest(arms, createRng(1));
    expect(p[0]! + p[1]!).toBeCloseTo(1, 6);
    expect(p[0]!).toBeGreaterThan(0.99);
    expect(probBest(arms, createRng(1))).toEqual(p);
    const close = probBest([{ sent: 50, replies: 5 }, { sent: 50, replies: 6 }], createRng(1));
    expect(Math.max(...close)).toBeLessThan(0.95);
  });
});

describe("puntuación que aprende", () => {
  it("no influye hasta tener muestra de ambos signos", () => {
    const m = emptyModel();
    for (let i = 0; i < MIN_OUTCOMES + 5; i++) train(m, lead(), 0, "t");
    expect(isReady(m)).toBe(false); // solo negativos
    expect(blendScore(70, m, lead())).toEqual({ score: 70, learned: null, weight: 0 });
  });

  it("aprende qué sectores responden y sube su puntuación", () => {
    const m = emptyModel();
    const rng = createRng(9);
    const good = lead({ sector: "clínica dental", city: "Vigo" });
    const bad = lead({ sector: "transporte", city: "Lugo" });
    for (let i = 0; i < 400; i++) {
      train(m, good, rng.chance(0.3) ? 1 : 0, "t");
      train(m, bad, rng.chance(0.03) ? 1 : 0, "t");
    }
    expect(isReady(m)).toBe(true);
    expect(predict(m, good)).toBeGreaterThan(predict(m, bad) * 3);
    const g = blendScore(60, m, good), b = blendScore(60, m, bad);
    expect(g.weight).toBeGreaterThan(0.5);
    expect(g.score).toBeGreaterThan(60);
    expect(b.score).toBeLessThan(60);
  });

  it("el motor entrena con los resultados de la simulación y el Archivista lo usa", async () => {
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(7), mode: "simulation" });
    await e.runTicks(220);
    const d = await read(e);
    checkInvariants(d);
    const m = d.learning!;
    expect(m.n).toBeGreaterThanOrEqual(MIN_OUTCOMES);
    expect(m.n).toBe(d.leads.filter((l) => l.metadata.learned).length);
    expect(m.positives).toBeGreaterThan(0);
    expect(d.leads.some((l) => typeof l.metadata.learnedScore === "number")).toBe(true);
    expect(d.events.some((ev) => ev.message.includes("La puntuación ya aprende"))).toBe(true);
  });
});

describe("retención legal en modo real", () => {
  it("sin autorización el email en frío a España queda retenido; al autorizar se libera y se envía", async () => {
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(2), mode: "live",
      clock: () => new Date("2026-12-01T10:00:00Z") });
    await e.store.mutate((d) => {
      for (const a of d.agents) if (a.id !== "sequencer" && a.id !== "copywriter") a.pausedBy = "human";
      d.leads.push(lead({ id: "l1" }), lead({ id: "l2", email: "luis@gestoriatajo.es", company: "Otra" }));
    });
    await e.runTicks(3);
    let d = await read(e);
    expect(d.leads.every((l) => l.metadata.legalHold)).toBe(true);
    expect(d.leads.every((l) => l.stage === "qualified")).toBe(true);
    expect(d.events.some((ev) => ev.type === "anomaly")).toBe(true);

    await e.setColdEmailAck("ES", true, "titular");
    await e.tick();
    d = await read(e);
    expect(d.leads.find((l) => l.id === "l1")!.stage).toBe("contacted"); // genérica: sale
    expect(d.leads.find((l) => l.id === "l2")!.stage).toBe("qualified");  // personal: sigue retenida
    expect(d.leads.find((l) => l.id === "l2")!.metadata.legalHold).toBeTruthy();
  });
});
