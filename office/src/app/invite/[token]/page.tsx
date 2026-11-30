import type { Metadata } from "next";
import Link from "next/link";

import { AuthForm, AuthShell } from "@/components/platform/AuthForm";
import { BRAND } from "@/lib/brand";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Invitación · ${BRAND.name}` };

export default async function InvitePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ signup?: string }> }) {
  const { token } = await params;
  const { signup } = await searchParams;
  const info = await getPlatform().inviteInfo(token);
  if (!info) {
    return <AuthShell title="Invitación no válida" subtitle="El enlace ha caducado o ya se usó. Pide una nueva invitación."><Link href="/login" className="text-accent underline">Ir a entrar</Link></AuthShell>;
  }
  const invite = { token, ...info };
  const asSignup = signup === "1" || !info.existingUser;
  return (
    <AuthShell title={`Únete a ${info.workspaceName}`} subtitle={asSignup ? "Crea tu cuenta para entrar al equipo." : "Entra con tu cuenta para aceptar la invitación."}>
      <AuthForm mode={asSignup ? "signup" : "login"} invite={invite} />
    </AuthShell>
  );
}
