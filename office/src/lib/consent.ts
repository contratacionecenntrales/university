/** Texto de consentimiento que ve quien rellena el formulario (queda guardado en el lead como prueba). */
export const consentText = (company: string) =>
  `Acepto que ${company} me contacte por email o teléfono para enviarme la auditoría gratuita y una propuesta. Puedo darme de baja en cualquier momento.`;

/** Límite sencillo en memoria por clave (ventana deslizante). */
const hits = new Map<string, number[]>();
export function rateOk(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 50_000) hits.clear();
  return arr.length <= max;
}
