import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/components/platform/AuthForm";
import { BRAND } from "@/lib/brand";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Confirmar email · ${BRAND.name}` };

export default async function VerifyEmailPage({ params }: { params: Promise<{ token: string }> }) {
  const r = await getPlatform().verifyEmail((await params).token);
  return r.ok
    ? <AuthShell title="Email confirmado" subtitle={`${r.email} ya está verificado.`}><Link href="/app" className="font-semibold text-accent underline" data-testid="verified">Ir a mi oficina</Link></AuthShell>
    : <AuthShell title="Enlace no válido" subtitle="El enlace ha caducado o ya se usó. Entra y pide uno nuevo desde el aviso de la parte superior."><Link href="/login" className="text-accent underline">Entrar</Link></AuthShell>;
}
