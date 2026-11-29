"use client";

import { useEffect, useState } from "react";

import type { Agent, BrainCategory, SharedBrainEntry } from "@/domain/types";
import { api } from "@/hooks/useOffice";

import { Button, Chip, inputCls, Modal } from "./ui";

const CATS: { id: BrainCategory; label: string }[] = [
  { id: "rule", label: "Reglas" }, { id: "knowledge", label: "Conocimiento" }, { id: "script", label: "Scripts" }, { id: "learning", label: "Aprendizajes" },
];
// scope: "all" | id de agente | "__keep__" (mantener el ámbito actual de varios agentes al editar)
const EMPTY = { category: "rule" as BrainCategory, title: "", content: "", priority: 3, scope: "all", keepScope: null as string[] | null };

export function BrainModal({ open, onClose, agents, version }: { open: boolean; onClose: () => void; agents: Agent[]; version: number }) {
  const [entries, setEntries] = useState<SharedBrainEntry[]>([]);
  const [cat, setCat] = useState<BrainCategory | "all">("all");
  const [q, setQ] = useState("");
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { if (open) void api<SharedBrainEntry[]>("/api/brain").then(setEntries); }, [open, version]);
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const shown = entries
    .filter((e) => (cat === "all" || e.category === cat) && `${e.title} ${e.content}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(b.active) - Number(a.active) || b.priority - a.priority || b.updatedAt.localeCompare(a.updatedAt));

  const submit = async () => {
    setErr(null);
    const scope = form.scope === "all" ? "all" : form.scope === "__keep__" && form.keepScope ? form.keepScope : [form.scope];
    const payload = { category: form.category, title: form.title, content: form.content, priority: form.priority as 1 | 2 | 3 | 4 | 5, scope };
    try {
      if (editing) await api(`/api/brain/${editing}`, "PATCH", payload);
      else await api("/api/brain", "POST", payload);
      setForm(EMPTY); setEditing(null);
      setEntries(await api<SharedBrainEntry[]>("/api/brain"));
    } catch (e) { setErr((e as Error).message); }
  };
  const patch = async (id: string, body: object) => { await api(`/api/brain/${id}`, "PATCH", body); setEntries(await api("/api/brain")); };
  const remove = async (id: string) => { if (!confirm("¿Eliminar esta entrada del Shared Brain?")) return; await api(`/api/brain/${id}`, "DELETE"); setEntries(await api("/api/brain")); };

  return (
    <Modal open={open} onClose={onClose} title="🧠 Shared Brain · memoria compartida" wide>
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap gap-2">
            {[{ id: "all" as const, label: "Todo" }, ...CATS].map((c) => (
              <button key={c.id} onClick={() => setCat(c.id)} className={`rounded-lg border px-3 py-1 text-sm ${cat === c.id ? "border-accent bg-accent/15" : "border-line text-muted"}`}>
                {c.label} <span className="text-muted">{c.id === "all" ? entries.length : entries.filter((e) => e.category === c.id).length}</span>
              </button>
            ))}
            <input className={`${inputCls} ml-auto w-48`} placeholder="Buscar…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <ul className="space-y-2">
            {shown.map((e) => (
              <li key={e.id} className={`rounded-xl border border-line bg-panel-2 p-3 ${e.active ? "" : "opacity-50"}`}>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <Chip className="text-learning">{CATS.find((c) => c.id === e.category)?.label}</Chip>
                  <Chip className="text-muted">P{e.priority}</Chip>
                  <Chip className="text-muted">{e.scope === "all" ? "todos los agentes" : e.scope.map((s) => names.get(s) ?? s).join(", ")}</Chip>
                  <span className="text-muted">por {e.updatedBy}</span>
                </div>
                <h4 className="mt-1 text-sm font-semibold">{e.title}</h4>
                <p className="text-sm text-muted">{e.content}</p>
                <div className="mt-2 flex gap-1.5">
                  <Button className="px-2 py-1 text-xs" onClick={() => patch(e.id, { active: !e.active })}>{e.active ? "Desactivar" : "Activar"}</Button>
                  <Button className="px-2 py-1 text-xs" onClick={() => { setEditing(e.id); setForm({ category: e.category, title: e.title, content: e.content, priority: e.priority,
                    scope: e.scope === "all" ? "all" : e.scope.length > 1 ? "__keep__" : e.scope[0]!, keepScope: e.scope === "all" ? null : e.scope }); }}>Editar</Button>
                  <Button className="px-2 py-1 text-xs" variant="danger" onClick={() => remove(e.id)}>Eliminar</Button>
                </div>
              </li>
            ))}
            {!shown.length && <li className="py-6 text-center text-sm text-muted">Sin entradas.</li>}
          </ul>
        </div>
        <form className="h-fit space-y-2 rounded-xl border border-line bg-panel-2 p-3 lg:sticky lg:top-0" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <h3 className="text-sm font-semibold">{editing ? "Editar entrada" : "Nueva entrada"}</h3>
          <div className="grid grid-cols-2 gap-2">
            <select className={inputCls} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as BrainCategory })} aria-label="Categoría">
              {CATS.map((c) => <option key={c.id} value={c.id}>{c.label.replace(/s$/, "")}</option>)}
            </select>
            <select className={inputCls} value={form.priority} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} aria-label="Prioridad">
              {[5, 4, 3, 2, 1].map((p) => <option key={p} value={p}>Prioridad {p}</option>)}
            </select>
          </div>
          <select className={inputCls} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} aria-label="Ámbito">
            <option value="all">Todos los agentes</option>
            {form.keepScope && form.keepScope.length > 1 && (
              <option value="__keep__">Actual: {form.keepScope.map((s) => names.get(s) ?? s).join(", ")}</option>
            )}
            {agents.map((a) => <option key={a.id} value={a.id}>Solo {a.name}</option>)}
          </select>
          <input className={inputCls} placeholder="Título" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          <textarea className={`${inputCls} min-h-28`} placeholder="Contenido" value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} required />
          {err && <p className="text-xs text-paused">{err}</p>}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" className="flex-1">{editing ? "Guardar" : "Añadir al cerebro"}</Button>
            {editing && <Button onClick={() => { setEditing(null); setForm(EMPTY); }}>Cancelar</Button>}
          </div>
        </form>
      </div>
    </Modal>
  );
}
