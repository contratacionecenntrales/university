// Aviso de IA obligatorio en cada llamada e informe semanal por email.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { AI_DISCLOSURE } from "@/agents/behaviors";
import { buildWorkspaceConnectors } from "@/connectors";
import type { CallResult, VoiceConnector } from "@/connectors/types";
import { MemoryAdapter } from "@/db/adapters";
import type { Lead } from "@/domain/types";
import { resetKeyCache } from "@/platform/crypto";
import { readOutbox } from "@/platform/email";
import { runReportEmails, type ReportForEmail } from "@/platform/notify";
import { Platform } from "@/platform/service";
import { MemoryPlatformPersistence, PlatformStore } from "@/platform/store";
import { createRng } from "@/lib/sim";
import { Engine } from "@/orchestrator/engine";

beforeAll(() => { process.env.STORAGE_DRIVER = "memory"; process.env.PLATFORM_SECRET = "r".repeat(40); resetKeyCache(); });

describe("llamadas", () => {
  it("el guion de cada llamada empieza con el aviso de que es una IA", async () => {
    const scripts: string[] = [];
    const voice: VoiceConnector = {
      status: () => ({ id: "voice", label: "Voz", mode: "live", detail: "espía" }),
      call: async (_lead: Lead, script: string): Promise<CallResult> => { scripts.push(script); return { outcome: "no_answer", durationSec: 0, tokens: 0, costUsd: 0 }; },
    };
    const e = new Engine({ adapter: new MemoryAdapter(), connectors: { ...buildWorkspaceConnectors("demo"), voice }, rng: createRng(5), mode: "simulation" });
    await e.store.mutate((d) => { for (const a of d.agents) a.pausedBy = a.id === "caller" ? null : "human"; });
    await e.store.mutate((d) => {
      const now = new Date().toISOString();
      d.leads.push({ id: "tel1", company: "Dental Uno", contact: "Ana", email: null, phone: "+34 600 000 001", sector: "clínica dental", city: "Madrid", employees: 8,
        channel: "phone", stage: "qualified", score: 90, source: "x", variantId: null, touches: 0, lastTouchTick: null, lastTouchAt: null, lockedBy: null, lockUntilTick: null,
        history: [], metadata: {}, createdAt: now, updatedAt: now });
    });
    await e.runTicks(3);
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) expect(s.startsWith(AI_DISCLOSURE)).toBe(true);
    expect(AI_DISCLOSURE).toMatch(/inteligencia artificial/);
  });
});

describe("informe semanal por email", () => {
  it("se envía una vez por informe a los propietarios de espacios reales y se puede desactivar", async () => {
    process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "rep-"));
    process.env.EMAIL_PROVIDER = "log";
    const p = new Platform(new PlatformStore(new MemoryPlatformPersistence()));
    const live = await p.signup({ email: "dueno@clinica.test", name: "Ana", password: "clave-segura-1", company: "Clínica Sol", kind: "live" }, { ip: "1.2.3.4" });
    const demo = await p.signup({ email: "demo@x.test", name: "Luis", password: "clave-segura-1", company: "Demo", kind: "demo" }, { ip: "1.2.3.5" });
    let report: ReportForEmail = { id: "rep1", week: 1, text: "Informe de la semana 1: 2 clientes nuevos.", newClients: 2, cash: 4200, mrr: 580, meetings: 9, costPerMeetingEur: 1.5 };
    const registry = { usageOf: async () => null, reportOf: async (id: string) => (id === demo.workspace.id ? { ...report, id: "demo" } : report) };
    expect(await runReportEmails(p, registry, "https://app.test")).toBe(1);
    expect(await runReportEmails(p, registry, "https://app.test")).toBe(0); // ya enviado
    const out = (await readOutbox()).filter((m) => m.tag === "weekly_report");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ to: "dueno@clinica.test" });
    expect(out[0]!.subject).toMatch(/9 reuniones, 2 clientes nuevos/);
    expect(out[0]!.text).toContain("Coste por reunión: 1,5 €");
    report = { ...report, id: "rep2", week: 2 };
    const ctx = await p.access((await p.session(live.token))!, null, "configure");
    await p.updateWorkspace(ctx, { profile: { weeklyEmail: false } });
    expect(await runReportEmails(p, registry, "https://app.test")).toBe(0);
  });
});
