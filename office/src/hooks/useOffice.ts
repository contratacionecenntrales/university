"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { OfficeSnapshot } from "@/domain/types";

export type LiveSnapshot = OfficeSnapshot & { running: boolean };

/** Suscripción en tiempo real (SSE) con reconexión y sondeo de respaldo. */
export function useOffice() {
  const [snap, setSnap] = useState<LiveSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    const r = await fetch("/api/state", { cache: "no-store" });
    if (r.status === 401) { location.href = "/login"; return; } // sesión caducada
    if (r.ok) setSnap(await r.json());
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => { setConnected(true); if (poll.current) { clearInterval(poll.current); poll.current = null; } };
      es.onmessage = (ev) => { try { setSnap(JSON.parse(ev.data)); } catch { /* ignorar */ } };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (!poll.current) poll.current = setInterval(() => { void refresh(); }, 3000);
        retry = setTimeout(connect, 5000);
      };
    };
    connect();
    return () => { es?.close(); if (retry) clearTimeout(retry); if (poll.current) clearInterval(poll.current); };
  }, [refresh]);

  return { snap, connected, refresh };
}

export async function api<T = unknown>(url: string, method: "GET" | "POST" | "PATCH" | "DELETE" = "GET", data?: unknown): Promise<T> {
  const r = await fetch(url, {
    method, cache: "no-store",
    headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((json as { error?: string }).error ?? r.statusText);
  return json as T;
}
