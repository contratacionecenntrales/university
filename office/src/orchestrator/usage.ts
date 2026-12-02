// Uso mensual de un espacio de trabajo (para límites del plan, facturación y la consola de la plataforma).
import type { OfficeData } from "@/domain/types";

export interface MonthlyUsage {
  month: string; // AAAA-MM
  costUsd: number;
  tokens: number;
  sends: number;
  calls: number;
  leads: number;
  meetings: number;
  /** Avisos del límite mensual de IA ya emitidos este mes. */
  warned80?: boolean;
  capped?: boolean;
}

const fresh = (month: string): MonthlyUsage => ({ month, costUsd: 0, tokens: 0, sends: 0, calls: 0, leads: 0, meetings: 0 });

/** Contadores del mes en curso (al cambiar de mes, el anterior pasa al histórico: últimos 12). */
export function usage(d: OfficeData, nowIso: string = new Date().toISOString()): MonthlyUsage {
  const month = nowIso.slice(0, 7);
  const c = d.counters;
  if (!c.usage || c.usage.month !== month) {
    if (c.usage) {
      c.usageHistory = [...(c.usageHistory ?? []), c.usage].slice(-12);
    }
    c.usage = fresh(month);
  }
  return c.usage;
}

export function track(d: OfficeData, field: "sends" | "calls" | "leads" | "meetings", n = 1, nowIso?: string): void {
  usage(d, nowIso)[field] += n;
}
