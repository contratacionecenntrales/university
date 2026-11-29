"use client";

import { useEffect, type ReactNode } from "react";

import type { AgentStatus, Risk } from "@/domain/types";

export const STATUS_LABEL: Record<AgentStatus, string> = {
  working: "Trabajando", idle: "En espera", paused: "En pausa", learning: "Aprendiendo", needs_decision: "Decisión",
};
export const STATUS_VAR: Record<AgentStatus, string> = {
  working: "var(--working)", idle: "var(--idle)", paused: "var(--paused)", learning: "var(--learning)", needs_decision: "var(--needs)",
};
export const RISK_STYLE: Record<Risk, string> = {
  low: "text-working border-working/40", medium: "text-needs border-needs/40",
  high: "text-paused border-paused/40", critical: "text-white bg-paused border-paused",
};
export const RISK_LABEL: Record<Risk, string> = { low: "riesgo bajo", medium: "riesgo medio", high: "riesgo alto", critical: "crítico" };

export function StatusPill({ status }: { status: AgentStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">
      <i className="size-2 rounded-full" style={{ background: STATUS_VAR[status] }} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function Chip({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-[11px] ${className}`}>{children}</span>;
}

export function Button({ children, onClick, variant = "default", disabled, title, type = "button", className = "" }: {
  children: ReactNode; onClick?: () => void; variant?: "default" | "primary" | "ok" | "danger" | "ghost";
  disabled?: boolean; title?: string; type?: "button" | "submit"; className?: string;
}) {
  const styles = {
    default: "border-line bg-panel hover:border-accent",
    primary: "border-accent bg-accent text-white hover:brightness-110",
    ok: "border-working bg-working text-[#04210f] hover:brightness-110",
    danger: "border-paused/60 text-paused hover:bg-paused/10",
    ghost: "border-transparent hover:bg-panel-2",
  }[variant];
  return (
    <button type={type} title={title} onClick={onClick} disabled={disabled}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}>
      {children}
    </button>
  );
}

export function Sparkline({ values, color = "var(--accent)", width = 120, height = 28 }: { values: number[]; color?: string; width?: number; height?: number }) {
  if (!values.length) return <svg width={width} height={height} aria-hidden />;
  const max = Math.max(1, ...values);
  const step = width / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - (v / max) * (height - 4)).toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} role="img" aria-label="Actividad reciente">
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
    </svg>
  );
}

/** Panel lateral deslizante. */
export function SlideOver({ open, onClose, title, subtitle, actions, children, footer }: {
  open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  return (
    <>
      <div onClick={onClose} className={`fixed inset-0 z-30 bg-black/45 transition-opacity ${open ? "opacity-100" : "pointer-events-none opacity-0"}`} />
      <aside aria-hidden={!open} role="dialog" aria-label={typeof title === "string" ? title : undefined}
        className={`fixed right-0 top-0 z-40 flex h-dvh w-full max-w-[480px] flex-col border-l border-line bg-panel shadow-2xl transition-transform duration-200 ${open ? "translate-x-0" : "translate-x-full"}`}>
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            {subtitle && <div className="mt-0.5 text-sm text-muted">{subtitle}</div>}
          </div>
          <div className="flex shrink-0 gap-2">{actions}<Button variant="ghost" onClick={onClose} title="Cerrar">✕</Button></div>
        </header>
        <div className="flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer && <div className="border-t border-line px-4 py-3">{footer}</div>}
      </aside>
    </>
  );
}

/** Modal centrado. */
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-panel shadow-2xl sm:rounded-2xl ${wide ? "sm:max-w-5xl" : "sm:max-w-2xl"}`}>
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <Button variant="ghost" onClick={onClose} title="Cerrar">✕</Button>
        </header>
        <div className="overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

export const fieldCls = "rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none";
export const inputCls = "w-full rounded-lg border border-line bg-panel-2 px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none";

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}
