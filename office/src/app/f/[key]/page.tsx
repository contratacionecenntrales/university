import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AuditForm } from "@/components/platform/AuditForm";
import { consentText } from "@/lib/consent";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Auditoría gratuita", robots: { index: false } };

type Props = { params: Promise<{ key: string }>; searchParams: Promise<{ ref?: string }> };

/** Formulario de auditoría de un espacio: se enlaza desde su web, sus anuncios o el enlace de referido de un cliente. */
export default async function PublicForm({ params, searchParams }: Props) {
  const { key } = await params;
  const { ref } = await searchParams;
  const ws = await getPlatform().workspaceByPublicKey(key);
  if (!ws || ws.kind !== "live" || ws.suspended) notFound();
  const refCode = ref && /^[a-z0-9]{6,16}$/.test(ref) ? ref : undefined;
  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <h1 className="text-2xl font-bold">{ws.name}</h1>
      {refCode && <p className="mt-2 text-sm text-muted">Te llega por recomendación de un cliente nuestro: gracias por confiar.</p>}
      <div className="mt-6"><AuditForm formKey={key} consentText={consentText(ws.name)} page={refCode ? "referido" : "formulario"} refCode={refCode} /></div>
    </main>
  );
}
