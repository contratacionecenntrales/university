// Bandido multibrazo con muestreo de Thompson (Beta-Bernoulli).
// En vez de repartir los envíos al 50 % hasta el final de un A/B, cada envío va a la variante que gana
// en una muestra de su distribución de tasa de respuesta: lo que funciona recibe más tráfico pronto,
// y se sigue probando lo dudoso. Decide con mucha menos muestra que un test z.
import type { Rng } from "./sim";

interface Arm { sent: number; replies: number }

/** Normal estándar (Box-Muller). */
function normal(rng: Rng): number {
  const u = Math.max(rng.next(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.next());
}

/** Gamma(k, 1) por Marsaglia-Tsang (k < 1 con el truco de potencia). */
function gamma(rng: Rng, k: number): number {
  if (k < 1) return gamma(rng, k + 1) * Math.pow(Math.max(rng.next(), 1e-12), 1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do { x = normal(rng); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = rng.next();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(Math.max(u, 1e-12)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** Muestra de Beta(a, b). */
export function betaSample(rng: Rng, a: number, b: number): number {
  const x = gamma(rng, a), y = gamma(rng, b);
  return x / (x + y);
}

const sampleArm = (rng: Rng, v: Arm) => betaSample(rng, 1 + v.replies, 1 + Math.max(0, v.sent - v.replies));

/** Elige la variante para el próximo envío (Thompson sampling). `prior` añade pseudo-respuestas/pseudo-fallos
 * (p. ej. lo aprendido en otras empresas): pesa al principio y se diluye en cuanto hay datos propios. */
export function thompsonPick<T extends Arm>(arms: readonly T[], rng: Rng, prior?: (a: T) => { a: number; b: number } | null): T {
  if (arms.length === 1) return arms[0]!;
  let best = arms[0]!, top = -1;
  for (const a of arms) {
    const p = prior?.(a);
    const s = p ? betaSample(rng, 1 + p.a + a.replies, 1 + p.b + Math.max(0, a.sent - a.replies)) : sampleArm(rng, a);
    if (s > top) { top = s; best = a; }
  }
  return best;
}

/** Probabilidad de que cada variante sea la mejor (Monte Carlo sobre las posteriores). */
export function probBest<T extends Arm>(arms: readonly T[], rng: Rng, draws = 2000): number[] {
  const wins = arms.map(() => 0);
  for (let i = 0; i < draws; i++) {
    let bi = 0, top = -1;
    arms.forEach((a, j) => { const s = sampleArm(rng, a); if (s > top) { top = s; bi = j; } });
    wins[bi]!++;
  }
  return wins.map((w) => w / draws);
}
