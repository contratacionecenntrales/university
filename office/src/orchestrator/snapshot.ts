import { ZONES } from "@/domain/catalog";
import { type HandoffItem,
  AGENT_STATUSES, LEAD_STAGES, type AgentStatus, type ConnectorStatus, type GlobalMetrics, type LeadStage, type OfficeData,
  type OfficeSnapshot,
} from "@/domain/types";

import { channelHealth } from "@/agents/behaviors";
import { engineOf } from "./attribution";
import { goalStatus } from "./goals";
import { callInsights } from "./calls";
import { retentionView } from "./retention";

import { economics } from "./economics";

export function globalMetrics(d: Readonly<OfficeData>): GlobalMetrics {
  const byStage = Object.fromEntries(LEAD_STAGES.map((s) => [s, 0])) as Record<LeadStage, number>;
  for (const l of d.leads) byStage[l.stage]++;
  for (const [stage, n] of Object.entries(d.counters.archived ?? {})) byStage[stage as LeadStage] += n ?? 0;
  const agentsByStatus = Object.fromEntries(AGENT_STATUSES.map((s) => [s, 0])) as Record<AgentStatus, number>;
  for (const a of d.agents) agentsByStatus[a.status]++;
  let sent = 0, replies = 0;
  for (const e of d.events) {
    if (e.type === "email_sent" && !e.payload?.followup) sent++;
    if (e.type === "reply") replies++;
  }
  const h = channelHealth({ d: d as OfficeData });
  return {
    tick: d.counters.tick,
    leadsTotal: d.leads.length + Object.values(d.counters.archived ?? {}).reduce((a, b) => a + (b ?? 0), 0),
    byStage,
    sentToday: d.counters.sentToday,
    replyRatePct: sent ? Math.round((replies / sent) * 1000) / 10 : 0,
    bounceRatePct: Math.round(h.bounceRatePct * 10) / 10,
    spamRatePct: Math.round(h.spamRatePct * 100) / 100,
    meetings: byStage.meeting + byStage.won,
    costTodayUsd: Math.round(d.counters.costTodayUsd * 10000) / 10000,
    tokensToday: d.counters.tokensToday,
    pendingDecisions: d.decisions.filter((x) => x.status === "pending").length,
    agentsByStatus,
  };
}

export function buildSnapshot(d: Readonly<OfficeData>, mode: "simulation" | "live", connectors: ConnectorStatus[]): OfficeSnapshot {
  const llmMode = connectors.find((c) => c.id === "llm")?.mode === "live" ? "live" as const : "mock" as const;
  const pending = d.decisions.filter((x) => x.status === "pending");
  const resolved = d.decisions.filter((x) => x.status === "resolved").slice(-25);
  const m = globalMetrics(d);
  return {
    mode,
    zones: ZONES,
    agents: d.agents,
    decisions: [...pending, ...resolved],
    experiments: d.experiments.slice(-6),
    sources: d.sources,
    policy: d.policy,
    metrics: m,
    vault: {
      total: d.leads.length,
      archived: Object.values(d.counters.archived ?? {}).reduce((a, b) => a + (b ?? 0), 0),
      qualified: m.byStage.qualified,
      inPipeline: m.byStage.contacted + m.byStage.replied + m.byStage.meeting,
      suppressed: d.suppression.length,
    },
    // Para el feed: los movimientos de etapa se consultan en el Lead Vault, aquí solo hechos relevantes
    recentEvents: d.events.filter((e) => e.type !== "lead_moved").slice(-60),
    connectors,
    economics: economics(d, mode),
    handoff: handoffItems(d),
    callInsights: callInsights(d),
    network: d.network ?? null,
    retention: retentionView(d, d.events.at(-1)?.timestamp ?? new Date().toISOString()),
    goals: goalStatus(d, mode, d.events.at(-1)?.timestamp ?? new Date().toISOString()),
    campaign: d.campaign ? { id: d.campaign.id, name: d.campaign.name, region: d.campaign.region, sectors: d.campaign.sectors.length,
      municipalities: d.campaign.municipalities.length, signatureSet: !d.campaign.signature.includes("[Tu nombre]") } : null,
    jarvis: {
      mode: llmMode,
      messages: d.jarvis.messages.slice(-40),
      proposals: d.jarvis.proposals.filter((p) => p.status === "pending"),
    },
  };
}

const STATUS_ORDER: Record<string, number> = { ready: 0, called: 1, visit: 2, won: 3, lost: 4 };

/** Interesados para la bandeja: primero los pendientes de llamar, los más recientes arriba. */
export function handoffItems(d: Readonly<OfficeData>): HandoffItem[] {
  const calls = new Map<string, HandoffItem["calls"]>();
  for (const c of d.calls ?? []) calls.set(c.leadId, [{ at: c.at, outcome: c.outcome, techniques: c.analysis.techniques, objections: c.analysis.objections, nextStep: c.analysis.nextStep }, ...(calls.get(c.leadId) ?? [])]);
  return d.leads.filter((l) => l.handoff).map((l) => ({
    ...structuredClone(l.handoff!), leadId: l.id, company: l.company, sector: l.sector, city: l.city, contact: l.contact,
    phone: l.phone, email: l.email, website: typeof l.metadata.website === "string" ? l.metadata.website : null,
    referralCode: typeof l.metadata.referralCode === "string" ? l.metadata.referralCode : null, origin: engineOf(l),
    calls: (calls.get(l.id) ?? []).slice(0, 10),
  })).sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || b.readyAt.localeCompare(a.readyAt)).slice(0, 200);
}
