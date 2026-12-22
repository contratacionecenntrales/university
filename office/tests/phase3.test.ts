// Fase 3 · Piloto automático: director con objetivos, análisis de llamadas, retención y ventas extra,
// y aprendizaje anónimo entre empresas.
import { describe, expect, it } from "vitest";

import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import { createInitialData } from "@/db/store";
import { OFFERS } from "@/domain/offers";
import type { Lead, OfficeData } from "@/domain/types";
import { thompsonPick } from "@/lib/bandit";
import { createRng } from "@/lib/sim";
import { analyzeCall, callInsights, provenTechniques, recordCall } from "@/orchestrator/calls";
import { Engine } from "@/orchestrator/engine";
import { daysWithoutHuman, goalStatus, markInterested } from "@/orchestrator/goals";
import { closeDeal } from "@/orchestrator/money";
import { aggregate, angleFamily, contribution, K_MIN, networkPrior, type Contribution } from "@/orchestrator/network";
import { applySignal, churnRisk, completeTask, upsellMoment } from "@/orchestrator/retention";

import { checkInvariants } from "./invariants";

const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);
const engine = (mode: "simulation" | "live" = "simulation", seed = 5) =>
  new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(seed), mode, clock: () => new Date("2026-12-01T10:00:00Z") });

const lead = (over: Partial<Lead> = {}): Lead => ({
  id: `lead_${Math.random().toString(36).slice(2, 8)}`, company: "Clínica Sol", contact: "Ana", email: "ana@clinicasol.es", phone: null, sector: "Clínicas dentales",
  city: "Gijón", employees: 8, source: "maps", stage: "qualified", score: 80, touches: 0, lastTouchTick: null, lastTouchAt: null, variantId: null,
  history: [], metadata: {}, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", lockedBy: null, lockUntilTick: null, ...over,
} as Lead);

const YES_CALL = `Yo: ¿Tienes dos minutos?
Cliente: Sí.
Yo: ¿Cuántas llamadas pierdes a la semana cuando estás con un paciente?
Cliente: Unas diez. Ya tenemos recepcionista por la mañana.
Yo: Diez llamadas son unos 600 euros al mes. ¿Te parece si paso el jueves a las 10?
Cliente: Vale, quedamos el jueves.`;
const NO_CALL = `Yo: Le llamo de labs24k, tenemos una solución de oficina virtual con IA muy completa.
Cliente: Es caro, no me interesa.
Yo: Le mando información.`;

describe("director con objetivos", () => {
  it("por debajo del ritmo sube la cuota dentro de sus límites, sin pasarse del máximo, y lo deja en su diario", async () => {
    const e = engine();
    await e.setPolicy({ simTicksPerDay: 20, dailySendCap: 30, goals: { enabled: true, interestedPerWeek: 500, maxDailySendCap: 90 } });
    await e.runTicks(220);
    const d = await read(e);
    expect(d.policy.dailySendCap).toBeGreaterThan(30);
    expect(d.policy.dailySendCap).toBeLessThanOrEqual(90);
    expect(d.director!.log.some((l) => l.kind === "auto" && l.text.includes("cuota diaria"))).toBe(true);
    expect(d.counters.interested).toBeGreaterThan(0);
    checkInvariants(d);
  });

  it("apagado no toca nada; con muchos interesados sin llamar baja el ritmo para no enfriarlos", async () => {
    const off = engine();
    await off.setPolicy({ simTicksPerDay: 20, dailySendCap: 30 });
    await off.runTicks(120);
    expect((await read(off)).policy.dailySendCap).toBe(30);

    const e = engine();
    await e.setPolicy({ simTicksPerDay: 20, dailySendCap: 200, goals: { enabled: true, interestedPerWeek: 1, minDailySendCap: 20, maxDailySendCap: 300 } });
    await e.runTicks(120);
    const d = await read(e);
    expect(d.policy.dailySendCap).toBeLessThan(200);
    expect(d.policy.dailySendCap).toBeGreaterThanOrEqual(20);
  });

  it("los días sin intervenir se reinician cuando una persona decide, pausa o cambia la política", async () => {
    const e = engine();
    await e.setPolicy({ simTicksPerDay: 10 });
    await e.runTicks(50);
    let d = await read(e);
    expect(daysWithoutHuman(d, "simulation", "2026-12-01T10:00:00Z")).toBe(5);
    await e.setAgentPaused("prospector", true);
    d = await read(e);
    expect(daysWithoutHuman(d, "simulation", "2026-12-01T10:00:00Z")).toBe(0);
    expect(d.director!.log.at(-1)!.kind).toBe("human");
  });

  it("parada de emergencia: todo en pausa y piloto apagado; reanudar solo quita esa pausa", async () => {
    const e = engine();
    await e.setAgentPaused("caller", true, "Mía");
    await e.emergencyStop("Dueño");
    let d = await read(e);
    expect(d.policy.autopilot).toBe(false);
    expect(d.agents.every((a) => a.pausedBy)).toBe(true);
    const n = await e.resumeAfterEmergency("Dueño");
    d = await read(e);
    expect(n).toBe(d.agents.length - 1);
    expect(d.agents.find((a) => a.id === "caller")!.pausedReason).toBe("Mía");
    expect(d.agents.filter((a) => a.pausedBy)).toHaveLength(1);
  });

  it("lo que mueve dinero lo pregunta con riesgo alto y nunca se resuelve solo", async () => {
    const e = engine();
    await e.setPolicy({ simTicksPerDay: 10, autoResolveMaxRisk: "high", autoResolveAfterTicks: 1,
      acquisition: { monthlySpendEur: { anuncios: 3000 } }, goals: { enabled: true, maxCostPerInterestedEur: 10 } });
    await e.runTicks(120);
    const d = await read(e);
    const ask = d.decisions.find((x) => x.id.endsWith(":goal-spend-anuncios"));
    expect(ask?.risk).toBe("high");
    expect(ask?.options.find((o) => o.recommended)?.action).toMatchObject({ type: "set_engine_spend", engine: "anuncios", monthlyEur: 1500 });
    // high ≤ autoResolveMaxRisk: lo resuelve la autonomía, pero solo baja el gasto (nunca lo sube)
    if (ask?.status === "resolved") expect(d.policy.acquisition.monthlySpendEur.anuncios).toBeLessThanOrEqual(3000);
  });

  it("un interesado cuenta una sola vez y alimenta el ritmo semanal", () => {
    const d = createInitialData();
    const l = lead();
    markInterested(d, l, "2026-12-01T10:00:00Z");
    markInterested(d, l, "2026-12-01T11:00:00Z");
    expect(d.counters.interested).toBe(1);
    expect(goalStatus(d, "simulation", "2026-12-01T10:00:00Z").last7).toBe(1);
  });
});

describe("análisis de llamadas", () => {
  it("separa quién habla y detecta técnicas, objeciones, reparto de palabra y siguiente paso", () => {
    const a = analyzeCall(YES_CALL);
    expect(a.techniques).toEqual(expect.arrayContaining(["permiso", "pregunta_dolor", "cifra_euros", "visita_concreta"]));
    expect(a.objections).toEqual(["ya_tenemos"]);
    expect(a.talkRatioPct).toBeGreaterThan(50);
    expect(a.nextStep).toMatch(/jueves/);
    expect(analyzeCall(NO_CALL).objections).toContain("precio");
    // Sin hablantes marcados también analiza (todo el texto)
    expect(analyzeCall("Le dije que pierde 400 euros al mes y quedamos el martes a las 9").techniques).toContain("cifra_euros");
  });

  it("con suficientes llamadas calcula qué precede a un sí y escribe el guion del sector", () => {
    const d = createInitialData();
    const l = lead();
    for (let i = 0; i < 4; i++) recordCall(d, l, { outcome: "visit", transcript: YES_CALL, by: "yo", now: "2026-12-01T10:00:00Z" });
    for (let i = 0; i < 4; i++) recordCall(d, l, { outcome: "no", transcript: NO_CALL, by: "yo", now: "2026-12-01T10:00:00Z" });
    recordCall(d, l, { outcome: "no_answer", transcript: "no contesta", by: "yo", now: "2026-12-01T10:00:00Z" });
    const s = callInsights(d)[0]!;
    expect(s.calls).toBe(8); // «no contesta» no cuenta
    expect(s.positiveRate).toBe(0.5);
    const top = provenTechniques(d, l.sector);
    expect(top[0]!.lift).toBeCloseTo(2, 5);
    expect(top.map((t) => t.id)).toContain("cifra_euros");
    const brain = d.brain.find((b) => b.title === `Guion que funciona: ${l.sector}`)!;
    expect(brain.content).toMatch(/8 llamadas/);
    expect(brain.content).toMatch(/Es caro/);
  });

  it("registrar una llamada en un interesado mueve su ficha y lo guarda en la bandeja", async () => {
    const e = engine();
    await e.setPolicy({ simTicksPerDay: 20 });
    await e.applyCampaign((await import("@/campaigns/asturias")).ASTURIAS_OFICINAS_VIRTUALES);
    let id: string | undefined;
    for (let i = 0; i < 40 && !id; i++) { await e.runTicks(10); id = (await e.snapshot()).handoff[0]?.leadId; }
    expect(id).toBeTruthy();
    const log = await e.logCall(id!, { outcome: "visit", transcript: YES_CALL }, "Yo");
    expect(log.analysis.techniques.length).toBeGreaterThan(2);
    const h = (await e.snapshot()).handoff.find((x) => x.leadId === id)!;
    expect(h.status).toBe("visit");
    expect(h.calls[0]!.outcome).toBe("visit");
    expect(h.notes.at(-1)!.text).toMatch(/Llamada/);
  });
});

describe("retención y ventas extra", () => {
  const client = (d: OfficeData) => { closeDeal(d, lead({ company: "Fisio Norte" }), "2026-12-01T10:00:00Z"); return d.clients.at(-1)!; };

  it("las señales mueven la salud; el riesgo sube con motivos antes de que la salud se hunda", () => {
    const d = createInitialData();
    const c = client(d);
    c.healthHistory = [85, 85, 85, 85, 85, 85, 85];
    applySignal(c, { at: "2026-12-01T10:00:00Z", kind: "payment_failed", value: null });
    applySignal(c, { at: "2026-12-01T10:00:00Z", kind: "nps", value: 4 });
    expect(c.health).toBe(30);
    const r = churnRisk(c, "2026-12-02T10:00:00Z");
    expect(r.score).toBeGreaterThanOrEqual(90);
    expect(r.reasons.join(" ")).toMatch(/Pago fallido/);
    expect(r.reasons.join(" ")).toMatch(/NPS 4/);
    // Un cliente sano sin señales apenas tiene riesgo
    expect(churnRisk(client(d), "2026-12-02T10:00:00Z").score).toBeLessThan(30);
  });

  it("el momento de ampliar: contento, con recorrido y usando mucho; vendida suma caja una sola vez", () => {
    const d = createInitialData();
    const c = client(d);
    expect(upsellMoment(d, c, "2026-12-01T10:00:00Z")).toBeNull(); // recién llegado
    c.daysActive = 30;
    applySignal(c, { at: "2026-12-01T10:00:00Z", kind: "usage", value: 95 });
    expect(upsellMoment(d, c, "2026-12-01T10:00:00Z")).toMatch(/95 %/);
    const cash = d.counters.money.cash;
    c.tasks = [{ id: "t1", kind: "upsell", createdAt: "x", reason: "r", doneAt: null, result: null }];
    completeTask(d, c, "t1", "sold", "2026-12-02T10:00:00Z");
    expect(d.counters.money.cash).toBe(cash + OFFERS.upsell.setup);
    expect(upsellMoment(d, c, "2026-12-02T10:00:00Z")).toBeNull();
    expect(() => completeTask(d, c, "t1", "sold", "x")).toThrow(/ya cerrada/);
  });

  it("modo real: el riesgo crea una tarea para una persona (no se da por salvado) y la señal llega por webhook", async () => {
    const e = engine("live");
    const l = lead({ id: "lead_live1", stage: "won" });
    await e.store.mutate((d) => { d.leads.push(l); closeDeal(d, l, "2026-12-01T10:00:00Z"); });
    await e.externalEvent({ type: "signal", leadId: "lead_live1", signal: "payment_failed" });
    await e.externalEvent({ type: "signal", leadId: "lead_live1", signal: "nps", value: 3 });
    await expect(e.externalEvent({ type: "signal", leadId: "lead_live1", signal: "nps", value: 11 })).rejects.toThrow(/NPS/);
    let d = await read(e);
    expect(d.clients[0]!.health).toBe(30);
    const { runRetention } = await import("@/orchestrator/retention");
    await e.store.mutate((dd) => runRetention({ d: dd, tick: dd.counters.tick, now: "2026-12-02T10:00:00Z", rng: createRng(1), connectors: buildConnectors(), mode: "live", work: new Map() }));
    d = await read(e);
    const task = d.clients[0]!.tasks!.find((t) => t.kind === "success_call")!;
    expect(task.reason).toMatch(/Riesgo/);
    expect(d.clients[0]!.health).toBe(30); // sigue en 30 hasta que alguien llame
    await e.completeClientTask(d.clients[0]!.id, task.id, "done", "Yo");
    d = await read(e);
    expect(d.clients[0]!.health).toBe(70);
    expect((await e.snapshot()).retention.signalsConnected).toBe(true);
  });
});

describe("aprendizaje entre empresas", () => {
  const contrib = (rate: number, sent = 200, sector = "Clínicas dentales"): Contribution => ({
    sectors: { [sector]: { angles: { dolor: { sent, replies: Math.round(sent * rate) }, ahorro: { sent, replies: Math.round(sent * rate / 3) } },
      techniques: { cifra_euros: { uses: 6, yes: 5 }, permiso: { uses: 6, yes: 2 } }, calls: 12, callsYes: 6 } },
  });

  it("agrupa ángulos libres en familias comparables", () => {
    expect(angleFamily("llamadas perdidas")).toBe("dolor");
    expect(angleFamily("caso de éxito del sector")).toBe("prueba_social");
    expect(angleFamily("ahorro de tiempo")).toBe("ahorro");
    expect(angleFamily("auditoría gratis")).toBe("oferta");
  });

  it("solo publica un dato con al menos 3 empresas distintas y muestra suficiente", () => {
    expect(K_MIN).toBe(3);
    const two = aggregate([contrib(0.06), contrib(0.04)], "2026-12-01T10:00:00Z");
    expect(two.sectors["Clínicas dentales"]).toBeUndefined();
    const small = aggregate([contrib(0.06, 20), contrib(0.04, 20), contrib(0.05, 20)], "2026-12-01T10:00:00Z");
    expect(small.sectors["Clínicas dentales"]!.angles).toEqual([]); // 60 envíos < 100: el ángulo no se publica
    expect(small.sectors["Clínicas dentales"]!.techniques.length).toBeGreaterThan(0); // 36 llamadas de 3 empresas sí
    const n = aggregate([contrib(0.06), contrib(0.04), contrib(0.05)], "2026-12-01T10:00:00Z");
    const s = n.sectors["Clínicas dentales"]!;
    expect(n.contributors).toBe(3);
    expect(s.angles[0]).toMatchObject({ family: "dolor", companies: 3, sent: 600 });
    expect(s.angles[0]!.replyRate).toBeCloseTo(0.05, 5);
    expect(s.techniques[0]!.id).toBe("cifra_euros");
    expect(JSON.stringify(n)).not.toMatch(/@|lead_|Clínica Sol/);
  });

  it("la aportación de un espacio son solo contadores; el prior empuja al ángulo que funciona en la red", () => {
    const d = createInitialData();
    d.experiments = [{ id: "e1", name: "x", channel: "email", status: "running", winnerId: null, startedTick: 0, variants: [
      { id: "vA", label: "A", subject: "s", angle: "llamadas perdidas", sent: 0, replies: 0, bounces: 0, simTrueReplyRate: 0 },
      { id: "vB", label: "B", subject: "s", angle: "ahorro de tiempo", sent: 0, replies: 0, bounces: 0, simTrueReplyRate: 0 },
    ] }];
    d.leads = [lead({ variantId: "vA", touches: 1, metadata: { f_replied: true } }), lead({ variantId: "vB", touches: 1 })];
    const c = contribution(d);
    expect(c.sectors["Clínicas dentales"]!.angles).toEqual({ dolor: { sent: 1, replies: 1 }, ahorro: { sent: 1, replies: 0 } });
    expect(JSON.stringify(c)).not.toMatch(/ana@|Clínica Sol|lead_/);

    d.network = aggregate([contrib(0.08), contrib(0.07), contrib(0.09)], "2026-12-01T10:00:00Z");
    const pA = networkPrior(d, "llamadas perdidas", "Clínicas dentales")!;
    expect(pA.a + pA.b).toBeCloseTo(30, 5);
    const rng = createRng(3);
    const arms = d.experiments[0]!.variants;
    let a = 0;
    for (let i = 0; i < 2000; i++) if (thompsonPick(arms, rng, (v) => networkPrior(d, v.angle, "Clínicas dentales")).id === "vA") a++;
    expect(a / 2000).toBeGreaterThan(0.7); // sin datos propios, la red marca el punto de partida
    d.policy.network.use = false;
    expect(networkPrior(d, "llamadas perdidas", "Clínicas dentales")).toBeNull();
  });

  it("el espacio que no comparte no aporta, y las demos nunca", async () => {
    const demo = engine("simulation");
    expect(await demo.networkContribution()).toBeNull();
    const live = engine("live");
    expect(await live.networkContribution()).not.toBeNull();
    await live.setPolicy({ network: { share: false } });
    expect(await live.networkContribution()).toBeNull();
    await live.setNetwork(aggregate([contrib(0.06), contrib(0.04), contrib(0.05)], "2026-12-01T10:00:00Z"));
    expect((await live.snapshot()).network?.contributors).toBe(3);
  });
});
