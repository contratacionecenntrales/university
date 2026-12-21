// Puntuación que aprende: regresión logística en línea entrenada con resultados reales.
// Cada lead contactado deja una etiqueta (respondió con interés = 1; respuesta negativa, baja o
// secuencia agotada sin respuesta = 0). Con ~30 resultados (y de ambos tipos) el Archivista empieza
// a mezclar lo aprendido con la puntuación de cliente ideal; el peso crece con la muestra.
import type { Lead } from "@/domain/types";

import { isGenericAddress } from "@/compliance/rules";

export interface LearningModel {
  weights: number[];
  /** Resultados con los que se ha entrenado. */
  n: number;
  positives: number;
  updatedAt: string | null;
}

const SECTOR_BUCKETS = 16;
const CITY_BUCKETS = 16;
const BASE = 8;
export const FEATURES = BASE + SECTOR_BUCKETS + CITY_BUCKETS;
export const MIN_OUTCOMES = 30;
const LR = 0.08;
const L2 = 0.001;

export const emptyModel = (): LearningModel => ({ weights: Array(FEATURES).fill(0), n: 0, positives: 0, updatedAt: null });

const hash = (s: string, mod: number) => [...s.toLowerCase().trim()].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 17) % mod;

type LeadLike = Pick<Lead, "employees" | "phone" | "email" | "source" | "sector" | "city">;

/** Vector de rasgos (one-hot disperso): sesgo, tamaño, canales, origen, sector y municipio. */
export function features(l: LeadLike): number[] {
  const x = Array(FEATURES).fill(0) as number[];
  x[0] = 1;
  x[l.employees < 5 ? 1 : l.employees <= 50 ? 2 : 3] = 1;
  if (l.phone) x[4] = 1;
  if (l.email) x[5] = 1;
  if (l.email && isGenericAddress(l.email)) x[6] = 1;
  if (l.source === "referidos") x[7] = 1;
  x[BASE + hash(l.sector || "?", SECTOR_BUCKETS)] = 1;
  x[BASE + SECTOR_BUCKETS + hash(l.city || "?", CITY_BUCKETS)] = 1;
  return x;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

export function predict(m: LearningModel, l: LeadLike): number {
  const x = features(l);
  return sigmoid(x.reduce((s, xi, i) => s + xi * (m.weights[i] ?? 0), 0));
}

/** Un paso de descenso de gradiente con el resultado de un lead. */
export function train(m: LearningModel, l: LeadLike, label: 0 | 1, now: string): void {
  if (m.weights.length !== FEATURES) m.weights = Array(FEATURES).fill(0);
  const x = features(l);
  const err = predict(m, l) - label;
  for (let i = 0; i < FEATURES; i++) if (x[i] || m.weights[i]) m.weights[i] = m.weights[i]! - LR * (err * x[i]! + L2 * m.weights[i]!);
  m.n++;
  if (label === 1) m.positives++;
  m.updatedAt = now;
}

/** ¿Hay muestra suficiente (y de ambos signos) para fiarse? */
export const isReady = (m: LearningModel | undefined): m is LearningModel =>
  !!m && m.n >= MIN_OUTCOMES && m.positives >= 3 && m.n - m.positives >= 3;

/**
 * Mezcla la puntuación de cliente ideal con lo aprendido. Lo aprendido se expresa como «lift» sobre la tasa
 * base (1 = media → 50 puntos; el doble de probable → 100). Su peso sube con la muestra hasta un 60 %.
 */
export function blendScore(icp: number, m: LearningModel | undefined, l: LeadLike): { score: number; learned: number | null; weight: number } {
  if (!isReady(m)) return { score: icp, learned: null, weight: 0 };
  const base = m.positives / m.n;
  const learned = Math.max(0, Math.min(100, Math.round(50 * (predict(m, l) / base))));
  const weight = Math.min(0.6, m.n / 500);
  return { score: Math.round((1 - weight) * icp + weight * learned), learned, weight };
}
