// Cálculo de la calculadora de llamadas perdidas (sin dependencias: se usa también en el navegador).

/**
 * Euros al mes que se escapan por llamadas sin atender.
 * missedPct: parte de las llamadas que nadie coge (los estudios de pymes suelen dar 20–40 %);
 * convPct: de esas, cuántas habrían acabado en cliente. 22 días laborables.
 */
export function lostPerMonth(i: { callsPerDay: number; missedPct: number; convPct: number; valueEur: number }): number {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : 0));
  const calls = clamp(i.callsPerDay, 0, 2000), missed = clamp(i.missedPct, 0, 100) / 100, conv = clamp(i.convPct, 0, 100) / 100;
  return Math.round(calls * missed * conv * clamp(i.valueEur, 0, 1_000_000) * 22);
}
