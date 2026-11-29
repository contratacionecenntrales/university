"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";

import { CORE, VAULT_POSITION } from "@/domain/catalog";
import type { Agent, AgentStatus, IsoPosition, OfficeSnapshot, ZoneId } from "@/domain/types";

import { STATUS_LABEL, STATUS_VAR } from "./ui";

const TW = 64, TH = 32;
const iso = (x: number, y: number): [number, number] => [(x - y) * (TW / 2), (x + y) * (TH / 2)];
const pts = (a: [number, number][]) => a.map((p) => p.join(",")).join(" ");

export interface MapFilters { zone: ZoneId | "all"; status: AgentStatus | "all" }

function Desk({ x, y }: IsoPosition) {
  const w = 1.25, d = 0.8, h = 10;
  const a = iso(x, y), b = iso(x + w, y), c = iso(x + w, y + d), e = iso(x, y + d);
  const up = (p: [number, number]): [number, number] => [p[0], p[1] - h];
  return (
    <g>
      <polygon points={pts([up(a), up(b), up(c), up(e)])} fill="var(--desk-top)" />
      <polygon points={pts([up(e), up(c), c, e])} fill="var(--desk-l)" />
      <polygon points={pts([up(c), up(b), b, c])} fill="var(--desk-r)" />
    </g>
  );
}

function AgentSprite({ agent, pending, dim, onSelect, selected }: {
  agent: Agent; pending: number; dim: boolean; selected: boolean; onSelect: (id: string) => void;
}) {
  const { x, y } = agent.position;
  const [ax, ay] = iso(x + 0.15, y - 0.4);
  const [mx, my] = iso(x + 0.6, y + 0.2);
  const color = STATUS_VAR[agent.status];
  const icon = agent.status === "needs_decision" ? "!" : agent.status === "paused" ? "II" : agent.status === "learning" ? "✦" : null;
  return (
    <g className={`agent ${agent.status} ${dim ? "dim" : ""}`} tabIndex={0} role="button"
      aria-label={`${agent.name}: ${STATUS_LABEL[agent.status]}`} data-agent={agent.id}
      onClick={() => onSelect(agent.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(agent.id); } }}>
      <ellipse className="ring" cx={ax} cy={ay + 5} rx={19} ry={9.5} fill={selected ? color : "none"} fillOpacity={0.18} stroke={color} strokeWidth={2.2} />
      <g className="bob">
        <path d={`M ${ax - 11} ${ay + 1} q 11 -25 22 0 z`} fill={agent.avatarColor} />
        <circle cx={ax} cy={ay - 21} r={7.5} fill="var(--skin)" stroke="rgba(0,0,0,.25)" />
      </g>
      <Desk x={x} y={y} />
      <rect className="screen" x={mx - 10} y={my - 27} width={20} height={13} rx={2}
        fill={agent.status === "working" ? "var(--accent)" : "var(--desk-l)"} stroke="var(--desk-top)" />
      {icon && (
        <g className={agent.status === "needs_decision" ? "bubble-pop" : undefined}>
          <circle cx={ax + 15} cy={ay - 34} r={9} fill={color} />
          <text x={ax + 15} y={ay - 30} textAnchor="middle" fontSize={11} fontWeight={800} fill="#0b0f17">{icon}</text>
          {pending > 1 && <text x={ax + 27} y={ay - 39} fontSize={10} fontWeight={700} fill={color}>{pending}</text>}
        </g>
      )}
      <text x={ax + 8} y={ay + 31} textAnchor="middle" fontSize={13} fontWeight={650} fill="var(--text)">{agent.name}</text>
      <text x={ax + 8} y={ay + 46} textAnchor="middle" fontSize={11} fontWeight={600} fill={color}>{STATUS_LABEL[agent.status]}</text>
    </g>
  );
}

export function OfficeMap({ snap, selected, onSelect, onOpenBrain, onOpenVault, filters }: {
  snap: OfficeSnapshot; selected: string | null; onSelect: (id: string) => void;
  onOpenBrain: () => void; onOpenVault: () => void; filters: MapFilters;
}) {
  // ---- encuadre
  const bounds = useMemo(() => {
    const cs = snap.zones.flatMap((z) => [iso(z.origin.x, z.origin.y), iso(z.origin.x + z.size.w, z.origin.y),
      iso(z.origin.x + z.size.w, z.origin.y + z.size.h), iso(z.origin.x, z.origin.y + z.size.h)]);
    const xs = cs.map((p) => p[0]), ys = cs.map((p) => p[1]);
    const pad = 40;
    // margen derecho extra para el Lead Vault, que sobresale del vértice de su zona
    return { x: Math.min(...xs) - pad, y: Math.min(...ys) - 70, w: Math.max(...xs) - Math.min(...xs) + pad * 2 + 70, h: Math.max(...ys) - Math.min(...ys) + 130 };
  }, [snap.zones]);

  // ---- zoom / pan
  const [view, setView] = useState({ k: 1, tx: 0, ty: 0 });
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null);
  const toSvg = useCallback((clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * bounds.w, y: ((clientY - r.top) / r.height) * bounds.h };
  }, [bounds]);
  const zoomAt = useCallback((factor: number, cx = bounds.w / 2, cy = bounds.h / 2) => {
    setView((v) => {
      const k = Math.min(3, Math.max(0.6, v.k * factor));
      const f = k / v.k;
      return { k, tx: cx - (cx - v.tx) * f, ty: cy - (cy - v.ty) * f };
    });
  }, [bounds]);
  // Zoom con Ctrl/⌘ + rueda o pellizco en trackpad; la rueda sola sigue desplazando la página.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const p = toSvg(e.clientX, e.clientY);
      zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, p.x, p.y);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [toSvg, zoomAt]);
  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const r = svgRef.current!.getBoundingClientRect();
    const dx = ((e.clientX - d.x) / r.width) * bounds.w, dy = ((e.clientY - d.y) / r.height) * bounds.h;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) {
      d.moved = true;
      svgRef.current!.setPointerCapture(e.pointerId);
    }
    if (d.moved) setView((v) => ({ ...v, tx: d.tx + dx, ty: d.ty + dy }));
  };
  const onPointerUp = () => { setTimeout(() => { drag.current = null; }, 0); };
  const guardClick = (fn: () => void) => () => { if (!drag.current?.moved) fn(); };

  // ---- datos derivados
  const pending = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of snap.decisions) if (d.status === "pending") m.set(d.agentId, (m.get(d.agentId) ?? 0) + 1);
    return m;
  }, [snap.decisions]);
  const liveZones = new Set(snap.agents.filter((a) => a.status === "working" || a.status === "learning").map((a) => a.zone));
  const [cx, cy] = iso(CORE.x, CORE.y);
  const agents = [...snap.agents].sort((a, b) => a.position.x + a.position.y - (b.position.x + b.position.y));
  const [vx, vy] = iso(VAULT_POSITION.x, VAULT_POSITION.y);
  const director = snap.agents.find((a) => a.kind === "director");

  return (
    <div className="relative">
      <svg ref={svgRef} viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`} className="block h-auto w-full touch-pan-y select-none"
        role="img" aria-label="Mapa isométrico de la oficina virtual"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp} onPointerCancel={() => { drag.current = null; }}>
        {/* Zoom anclado a la esquina del viewBox, calculado explícitamente (sin transform-origin CSS, que Safari ignora en SVG) */}
        <g transform={`translate(${bounds.x + view.tx - view.k * bounds.x} ${bounds.y + view.ty - view.k * bounds.y}) scale(${view.k})`}>
          {/* Suelos de zona */}
          {snap.zones.map((z) => {
            const { x, y } = z.origin, { w, h } = z.size;
            const dim = filters.zone !== "all" && filters.zone !== z.id;
            const label = z.id === "calling" || z.id === "leadgen" ? iso(x + w, y + h) : iso(x, y);
            const ly = z.id === "calling" || z.id === "leadgen" ? label[1] + 24 : label[1] - 14;
            return (
              <g key={z.id} opacity={dim ? 0.35 : 1}>
                <polygon points={pts([iso(x, y), iso(x + w, y), iso(x + w, y + h), iso(x, y + h)])}
                  fill={z.color} fillOpacity={0.09} stroke={z.color} strokeOpacity={0.6} strokeWidth={1.6} />
                {Array.from({ length: w - 1 }, (_, i) => { const [a, b] = [iso(x + i + 1, y), iso(x + i + 1, y + h)]; return <line key={`v${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="var(--floor-grid)" />; })}
                {Array.from({ length: h - 1 }, (_, i) => { const [a, b] = [iso(x, y + i + 1), iso(x + w, y + i + 1)]; return <line key={`h${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="var(--floor-grid)" />; })}
                <text x={label[0]} y={ly} textAnchor="middle" fontSize={15} fontWeight={800} letterSpacing="0.08em" fill={z.color}>{z.name.toUpperCase()}</text>
              </g>
            );
          })}

          {/* Conexiones de cada zona con el Shared Brain */}
          {snap.zones.map((z) => {
            const [zx, zy] = iso(z.origin.x + z.size.w / 2, z.origin.y + z.size.h / 2);
            const live = liveZones.has(z.id);
            return <line key={`l-${z.id}`} className={live ? "link-live" : undefined} x1={zx} y1={zy} x2={cx} y2={cy - 18}
              stroke={z.color} strokeOpacity={live ? 0.85 : 0.25} strokeWidth={2} strokeDasharray={live ? undefined : "4 8"} />;
          })}
          {director && (() => { const [dx, dy] = iso(director.position.x + 0.15, director.position.y - 0.4); return (
            <line x1={dx} y1={dy} x2={cx} y2={cy - 18} stroke="var(--learning)" strokeWidth={3} strokeOpacity={0.6} className="link-live" />); })()}

          {/* Núcleo: Shared Brain */}
          <g className="agent" role="button" tabIndex={0} aria-label="Abrir Shared Brain" onClick={guardClick(onOpenBrain)}
            onKeyDown={(e) => { if (e.key === "Enter") onOpenBrain(); }}>
            <ellipse cx={cx} cy={cy + 4} rx={46} ry={23} fill="var(--learning)" fillOpacity={0.12} stroke="var(--learning)" strokeOpacity={0.5} />
            <circle className="core-pulse" cx={cx} cy={cy - 18} r={30} fill="var(--learning)" fillOpacity={0.25} />
            <circle cx={cx} cy={cy - 18} r={21} fill="var(--panel)" stroke="var(--learning)" strokeWidth={3} />
            <text x={cx} y={cy - 12} textAnchor="middle" fontSize={17}>🧠</text>
            <text x={cx} y={cy + 22} textAnchor="middle" fontSize={12} fontWeight={800} letterSpacing="0.06em" fill="var(--learning)">SHARED BRAIN</text>
          </g>

          {/* Lead Vault */}
          <g className="agent" role="button" tabIndex={0} aria-label="Abrir Lead Vault" onClick={guardClick(onOpenVault)}
            onKeyDown={(e) => { if (e.key === "Enter") onOpenVault(); }} opacity={filters.zone !== "all" && filters.zone !== "leadgen" ? 0.35 : 1}>
            {[0, 1, 2].map((i) => (
              <g key={i}>
                <ellipse cx={vx} cy={vy - i * 13} rx={26} ry={12} fill="#0369a1" stroke="#38bdf8" strokeWidth={1.2} />
                <rect x={vx - 26} y={vy - i * 13 - 13} width={52} height={13} fill="#075985" />
                <ellipse cx={vx} cy={vy - i * 13 - 13} rx={26} ry={12} fill="#0ea5e9" stroke="#7dd3fc" strokeWidth={1.2} />
              </g>
            ))}
            <text x={vx} y={vy - 52} textAnchor="middle" fontSize={11} fontWeight={800} fill="#38bdf8" letterSpacing="0.06em">LEAD VAULT</text>
            <text x={vx} y={vy + 28} textAnchor="middle" fontSize={12} fontWeight={700} fill="var(--text)">{snap.vault.total + snap.vault.archived} leads</text>
            <text x={vx} y={vy + 42} textAnchor="middle" fontSize={10.5} fill="var(--muted)">{snap.vault.qualified} cualif. · {snap.vault.inPipeline} en curso</text>
          </g>

          {/* Puestos */}
          {agents.map((a) => (
            <AgentSprite key={a.id} agent={a} pending={pending.get(a.id) ?? 0} selected={selected === a.id}
              dim={(filters.zone !== "all" && a.zone !== filters.zone) || (filters.status !== "all" && a.status !== filters.status)}
              onSelect={(id) => { if (!drag.current?.moved) onSelect(id); }} />
          ))}
        </g>
      </svg>

      <p className="pointer-events-none absolute bottom-2 left-3 hidden text-[11px] text-muted sm:block">Arrastra para mover · Ctrl/⌘ + rueda para zoom · clic en un agente para inspeccionarlo</p>
      <div className="absolute right-3 top-3 flex flex-col gap-1">
        {[["+", () => zoomAt(1.2)], ["−", () => zoomAt(1 / 1.2)], ["⟲", () => setView({ k: 1, tx: 0, ty: 0 })]].map(([label, fn]) => (
          <button key={label as string} onClick={fn as () => void} aria-label={label === "+" ? "Acercar" : label === "−" ? "Alejar" : "Restablecer vista"}
            className="size-8 rounded-lg border border-line bg-panel/90 text-sm backdrop-blur hover:border-accent">{label as string}</button>
        ))}
      </div>
    </div>
  );
}
