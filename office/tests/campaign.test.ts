// Campaña de Asturias y modo «llamas tú»: emails, analista de interés, entrega con ficha y avisos.
import { describe, expect, it } from "vitest";

import { campaignEmail, handoffAgent, intentAnalyst } from "@/agents/campaign";
import { ASTURIAS_OFICINAS_VIRTUALES as C, OPT_OUT, sectorOf } from "@/campaigns/asturias";
import { buildConnectors } from "@/connectors";
import { MemoryAdapter } from "@/db/adapters";
import type { Lead, OfficeData } from "@/domain/types";
import { interpret } from "@/jarvis/local";
import { TOOL_BY_NAME } from "@/jarvis/tools";
import { createRng, slug } from "@/lib/sim";
import type { TickCtx } from "@/orchestrator/context";
import { Engine } from "@/orchestrator/engine";
import { runHandoffEmails } from "@/platform/notify";

import { checkInvariants } from "./invariants";

const SIGNATURE = "Un saludo,\nMarta Prueba · Asturias IA\n600 000 000 · asturias-ia.es";
function engine(seed = 4) {
  return new Engine({ adapter: new MemoryAdapter(), connectors: buildConnectors(), rng: createRng(seed), mode: "simulation" });
}
const read = (e: Engine) => e.store.read((d) => structuredClone(d) as OfficeData);

function lead(over: Partial<Lead> = {}): Lead {
  return {
    id: "lead_t", company: "Dental Sella", sector: "clínica dental", city: "Ribadesella", contact: "Ana", email: "info@dentalsella.es", phone: null,
    stage: "qualified", score: 80, source: "clinicas-dentales", createdTick: 1, updatedTick: 1, touches: 0, history: [], metadata: {}, ...over,
  } as Lead;
}

describe("plantilla de campaña", () => {
  it("cubre Asturias: sectores con ganchos, objeciones y 3 pasos", () => {
    expect(C.sectors.length).toBeGreaterThanOrEqual(10);
    expect(C.municipalities).toContain("Oviedo");
    expect(C.municipalities).toContain("Gijón");
    for (const s of C.sectors) {
      expect(s.queries.length).toBeGreaterThan(0);
      expect(s.hooks.length).toBeGreaterThan(0);
      expect(s.objections.length).toBeGreaterThan(0);
    }
    expect(C.steps.map((s) => s.waitDays)).toEqual([0, 4, 7]);
    expect(sectorOf(C, "clínica dental")?.key).toBe("clinicas-dentales");
    expect(sectorOf(C, "veterinarias")?.label).toBe("veterinaria");
  });

  it("cada email sale personalizado, firmado y con la baja", () => {
    const c = { ...C, signature: SIGNATURE };
    for (let step = 0; step < c.steps.length; step++) {
      const m = campaignEmail(c, step, lead({ metadata: { hook: "En Ribadesella el verano llena la agenda en una semana." } }));
      expect(m.body).not.toMatch(/\{\{|\}\}/);
      expect(m.subject).not.toMatch(/\{\{|\}\}/);
      expect(m.body.endsWith(OPT_OUT)).toBe(true);
      if (step === 0) {
        expect(m.body).toContain("En Ribadesella el verano llena la agenda");
        expect(m.body).toContain("Marta Prueba");
      }
    }
    expect(campaignEmail(c, 0, lead(), "Una idea para {{empresa}}").subject).toBe("Una idea para Dental Sella");
  });
});

describe("campaña en la oficina", () => {
  it("aplicarla siembra el Shared Brain, activa «llamas tú» y pausa a los agentes que harías tú", async () => {
    const e = engine();
    await e.applyCampaign(C, { signature: SIGNATURE, dailySendCap: 30 });
    const d = await read(e);
    expect(d.campaign?.signature).toBe(SIGNATURE);
    expect(d.policy.handoff.enabled).toBe(true);
    expect(d.policy.dailySendCap).toBe(30);
    expect(d.brain.some((b) => b.title === `Campaña: ${C.name}`)).toBe(true);
    expect(d.brain.filter((b) => b.title.startsWith("Playbook: ")).length).toBe(C.sectors.length);
    for (const id of ["caller", "messenger", "scheduler", "closer", "objection_handler"]) {
      expect(d.agents.find((a) => a.id === id)?.pausedBy, id).toBe("human");
    }
    expect(d.sources.map((s) => s.id)).toEqual(C.sectors.map((s) => s.key));
    // Aplicarla dos veces no duplica el playbook
    await e.applyCampaign(C, { signature: SIGNATURE });
    expect((await read(e)).brain.filter((b) => b.title.startsWith("Playbook: ")).length).toBe(C.sectors.length);
  });

  it("en simulación entrega interesados con ficha, solo de Asturias y sin que nadie más les toque", async () => {
    const e = engine();
    await e.applyCampaign(C, { signature: SIGNATURE });
    await e.runTicks(500);
    const d = await read(e);
    expect(checkInvariants(d)).toEqual([]);
    expect(d.events.filter((ev) => ev.type === "error")).toEqual([]);
    const handed = d.leads.filter((l) => l.handoff);
    expect(handed.length).toBeGreaterThan(3);
    for (const l of handed) {
      expect(C.municipalities, l.company).toContain(l.city);
      // Nombre y email coherentes (la demostración no deja «Talleres X» en una academia ni dominios de otra empresa)
      if (l.email && l.source !== "referral") expect(l.email.split("@")[1], l.company).toMatch(new RegExp(`^${slug(l.company)}\\d*\\.es$`));
      expect(l.handoff!.brief.callScript.length).toBeGreaterThan(0);
      expect(l.handoff!.brief.proposal).toBeTruthy();
      // Tras la entrega ningún agente vuelve a escribirle ni a llamarle
      const from = l.history.findIndex((h) => h.agentId === "handoff");
      expect(from, l.company).toBeGreaterThanOrEqual(0);
      const after = l.history.slice(from).filter((h) => h.agentId !== "handoff");
      expect(after.filter((h) => /email|llamada|whatsapp/i.test(h.action)), l.company).toEqual([]);
    }
    // Emails enviados con la plantilla de la campaña
    expect(d.leads.some((l) => l.touches > 0)).toBe(true);
    const s = await e.snapshot();
    expect(s.handoff.length).toBe(handed.length);
    expect(s.campaign?.municipalities).toBe(C.municipalities.length);
  });

  it("la persona marca llamado, visita, ganado, más adelante o descartado", async () => {
    const e = engine();
    await e.applyCampaign(C, { signature: SIGNATURE });
    await e.runTicks(500);
    const ids = (await read(e)).leads.filter((l) => l.handoff?.status === "ready").map((l) => l.id);
    expect(ids.length).toBeGreaterThanOrEqual(3);
    const [a, b, c] = ids as [string, string, string];

    await e.updateHandoff(a, { status: "called", note: "Le llamo el lunes" }, "marta");
    await e.updateHandoff(a, { status: "visit", visitAt: "2027-01-12T10:00:00.000Z" }, "marta");
    await e.updateHandoff(a, { status: "won" }, "marta");
    await e.updateHandoff(b, { status: "later" }, "marta");
    await e.updateHandoff(c, { status: "lost", note: "Ya tienen proveedor" }, "marta");

    const d = await read(e);
    const la = d.leads.find((l) => l.id === a)!;
    expect(la.stage).toBe("won");
    expect(la.handoff?.visitAt).toBe("2027-01-12T10:00:00.000Z");
    expect(la.handoff?.notes.some((n) => n.text === "Le llamo el lunes")).toBe(true);
    const lb = d.leads.find((l) => l.id === b)!;
    expect(lb.handoff).toBeUndefined();
    expect(lb.stage).toBe("lost");
    expect(lb.metadata.softLost).toBe(true);
    expect(d.leads.find((l) => l.id === c)!.stage).toBe("lost");
    expect(checkInvariants(d)).toEqual([]);
    await expect(e.updateHandoff("no-existe", { status: "won" }, "marta")).rejects.toThrow(/no encontrado/);
  });

  it("una respuesta externa con texto pasa por el analista de interés", async () => {
    const e = engine();
    await e.applyCampaign(C, { signature: SIGNATURE });
    await e.runTicks(60);
    const target = (await read(e)).leads.find((l) => l.stage === "contacted" && l.email && !l.handoff);
    expect(target).toBeTruthy();
    await e.externalEvent({ type: "reply", email: target!.email!, positive: true, text: "Llámeme el martes y lo vemos", subject: "Re: idea" });
    const l = (await read(e)).leads.find((x) => x.id === target!.id)!;
    expect(l.stage).toBe("replied");
    expect(l.metadata.needsIntent).toBe(true);
    expect(l.metadata.replyText).toContain("Llámeme el martes y lo vemos");
  });
});

describe("analista de interés en modo real (LLM simulado)", () => {
  async function liveCtx(l: Lead): Promise<TickCtx> {
    const e = engine();
    await e.applyCampaign(C, { signature: SIGNATURE });
    const d = await read(e);
    d.leads = [l];
    return { d, tick: d.counters.tick, now: new Date().toISOString(), rng: createRng(1), connectors: buildConnectors(), mode: "live", work: new Map() } as TickCtx;
  }

  it("«llámeme» → listo → Entrega prepara la ficha", async () => {
    const ctx = await liveCtx(lead({ stage: "replied", touches: 1, metadata: { needsIntent: true, positive: true, replyText: "Me interesa, llámeme por la mañana." } }));
    await intentAnalyst(ctx, "intent");
    const l = ctx.d.leads[0]!;
    expect(l.metadata.intent).toBe("listo");
    expect(l.metadata.readyForHandoff).toBe(true);
    ctx.work = new Map();
    await handoffAgent(ctx, "handoff");
    expect(l.handoff?.status).toBe("ready");
    expect(l.handoff?.brief.callScript.length).toBeGreaterThan(0);
    expect(ctx.d.jarvis.messages.at(-1)?.text).toContain(l.company);
  });

  it("«no, gracias» → descartado, sin ficha", async () => {
    const ctx = await liveCtx(lead({ stage: "replied", touches: 1, metadata: { needsIntent: true, positive: false, replyText: "No nos hace falta, gracias." } }));
    await intentAnalyst(ctx, "intent");
    const l = ctx.d.leads[0]!;
    expect(l.metadata.intent).toBe("no_interesado");
    expect(l.stage).toBe("lost");
    expect(l.handoff).toBeUndefined();
  });

  it("un lead entregado no entra en la cola de ningún otro agente", async () => {
    const ctx = await liveCtx(lead({ stage: "replied", metadata: { needsIntent: true, replyText: "Llámeme" },
      handoff: { status: "ready", readyAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", intent: { category: "listo", reason: "", signals: [] }, replyText: "Llámeme",
        brief: { summary: "", whyNow: "", hook: "", proposal: "", callScript: [], likelyObjections: [], bestTime: null }, visitAt: null, notifiedAt: null, notes: [] } }));
    await intentAnalyst(ctx, "intent");
    expect(ctx.d.leads[0]!.metadata.needsIntent).toBe(true);
  });
});

describe("Jarvis y avisos", () => {
  it("Jarvis sabe a quién llamar", async () => {
    const e = engine();
    await e.applyCampaign(C, { signature: SIGNATURE });
    await e.runTicks(500);
    const ctx = { engine: e, actor: "marta", canAct: true } as unknown as Parameters<NonNullable<ReturnType<typeof TOOL_BY_NAME.get>>["run"]>[1];
    const out = (await TOOL_BY_NAME.get("interesados_listos")!.run({}, ctx)) as { pendientesDeLlamar: number; interesados: { empresa: string }[] };
    expect(out.pendientesDeLlamar).toBeGreaterThan(0);
    expect(out.interesados.length).toBeGreaterThan(0);
    const said = await interpret(e, "¿a quién llamo hoy?", ctx);
    expect(said).toContain(out.interesados[0]!.empresa);
  });

  it("avisa por email una sola vez de cada interesado nuevo", async () => {
    const sent: string[] = [];
    const pending = [{ leadId: "l1", company: "Dental Sella", sector: "clínica dental", city: "Ribadesella", contact: "Ana", phone: "600", email: "a@b.es", replyText: "Llámeme",
      brief: { summary: "Quiere verlo", whyNow: "Verano", proposal: "Recepción con IA", callScript: ["Hola"], likelyObjections: [], bestTime: null } }];
    const registry = {
      pendingHandoffs: async () => pending.splice(0),
      markHandoffNotified: async (_id: string, ids: string[]) => { sent.push(...ids); },
    };
    const platform = {
      store: { read: async (f: (d: unknown) => unknown) => f({ workspaces: [{ id: "w1", name: "Asturias IA", kind: "live", suspended: false }] }) },
      billingContacts: async () => ["dueno@asturias-ia.es"],
    } as unknown as Parameters<typeof runHandoffEmails>[0];
    const first = await runHandoffEmails(platform, registry as never, "https://app.example.com");
    const second = await runHandoffEmails(platform, registry as never, "https://app.example.com");
    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(sent).toEqual(["l1"]);
  });
});
