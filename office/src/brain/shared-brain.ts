// Shared Brain: memoria compartida de reglas, conocimiento, scripts y aprendizajes.
// Cada agente hereda las entradas activas cuyo ámbito le incluye, ordenadas por prioridad.
import type { BrainCategory, OfficeData, SharedBrainEntry } from "@/domain/types";
import { uid } from "@/lib/sim";

export const CATEGORY_LABEL: Record<BrainCategory, string> = {
  rule: "Regla", knowledge: "Conocimiento", learning: "Aprendizaje", script: "Script",
};

export function appliesTo(e: SharedBrainEntry, agentId: string): boolean {
  return e.scope === "all" || e.scope.includes(agentId);
}

export function entriesFor(d: Readonly<OfficeData>, agentId: string): SharedBrainEntry[] {
  return d.brain
    .filter((e) => e.active && appliesTo(e, agentId))
    .sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt));
}

/** Bloque de texto que se añade al prompt de sistema de un agente. */
export function contextFor(d: Readonly<OfficeData>, agentId: string, maxLearnings = 8): string {
  const all = entriesFor(d, agentId);
  const learnings = all.filter((e) => e.category === "learning").slice(0, maxLearnings);
  const rest = all.filter((e) => e.category !== "learning");
  if (!all.length) return "";
  return ["## Shared Brain (obligatorio respetarlo)",
    ...[...rest, ...learnings].map((e) => `- [${CATEGORY_LABEL[e.category]} · P${e.priority}] ${e.title}: ${e.content}`)].join("\n");
}

export interface BrainInput {
  category: BrainCategory;
  title: string;
  content: string;
  priority?: SharedBrainEntry["priority"];
  scope?: SharedBrainEntry["scope"];
  tags?: string[];
}

export function addEntry(d: OfficeData, input: BrainInput, by: string, now = new Date().toISOString()): SharedBrainEntry {
  const title = input.title.trim().slice(0, 160);
  const content = input.content.trim().slice(0, 4000);
  if (!title || !content) throw new Error("Título y contenido son obligatorios");
  const entry: SharedBrainEntry = {
    id: uid("brain"), category: input.category, title, content, priority: input.priority ?? 3,
    scope: input.scope ?? "all", tags: input.tags ?? [], active: true, updatedBy: by, updatedAt: now, createdAt: now,
  };
  d.brain.push(entry);
  return entry;
}

/** Inserta o actualiza por título (los aprendizajes del Director no se duplican). */
export function upsertByTitle(d: OfficeData, input: BrainInput, by: string, now = new Date().toISOString()): SharedBrainEntry {
  const existing = d.brain.find((e) => e.title === input.title && e.category === input.category);
  if (!existing) return addEntry(d, input, by, now);
  Object.assign(existing, {
    content: input.content, priority: input.priority ?? existing.priority, scope: input.scope ?? existing.scope,
    tags: input.tags ?? existing.tags, active: true, updatedBy: by, updatedAt: now,
  });
  return existing;
}

export function updateEntry(d: OfficeData, id: string, patch: Partial<BrainInput & { active: boolean }>, by: string): SharedBrainEntry {
  const e = d.brain.find((x) => x.id === id);
  if (!e) throw new Error("Entrada no encontrada");
  if (patch.title !== undefined) e.title = patch.title.trim().slice(0, 160);
  if (patch.content !== undefined) e.content = patch.content.trim().slice(0, 4000);
  if (patch.category) e.category = patch.category;
  if (patch.priority) e.priority = patch.priority;
  if (patch.scope) e.scope = patch.scope;
  if (patch.tags) e.tags = patch.tags;
  if (patch.active !== undefined) e.active = patch.active;
  e.updatedBy = by;
  e.updatedAt = new Date().toISOString();
  return e;
}

export function deleteEntry(d: OfficeData, id: string): void {
  const i = d.brain.findIndex((x) => x.id === id);
  if (i < 0) throw new Error("Entrada no encontrada");
  d.brain.splice(i, 1);
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Busca un script del cerebro que cubra una objeción (por etiquetas o título). */
export function findScript(d: Readonly<OfficeData>, agentId: string, objection: string): SharedBrainEntry | null {
  const o = norm(objection);
  const keywords: Record<string, string[]> = {
    precio: ["caro", "precio", "presupuesto", "coste"], proveedor: ["proveedor", "ya tenemos"],
    tiempo: ["tiempo", "ocupad"], email: ["escriban", "email", "correo"],
  };
  // Solo scripts de objeciones (etiqueta "objecion" o título "Objeción: …"): evita falsos positivos
  // como "contactar" ⊃ "cta" con el script de llamada a la acción.
  const isObjectionScript = (x: SharedBrainEntry) => x.category === "script" && (x.tags.includes("objecion") || norm(x.title).startsWith("objecion"));
  for (const e of entriesFor(d, agentId).filter(isObjectionScript)) {
    if (norm(e.title).includes(o) || o.includes(norm(e.title).replace(/^objecion: /, "").replace(/[«»"]/g, ""))) return e;
    for (const tag of e.tags) {
      const words = keywords[tag] ?? [norm(tag)];
      if (tag !== "objecion" && words.some((w) => o.includes(w))) return e;
    }
  }
  return null;
}
