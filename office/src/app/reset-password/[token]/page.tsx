import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/components/platform/AuthForm";
import { ResetForm } from "@/components/platform/PasswordForms";
import { BRAND } from "@/lib/brand";
import { getPlatform } from "@/platform/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Nueva contraseña · ${BRAND.name}` };

export default async function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!(await getPlatform().resetTokenValid(token))) {
    return <AuthShell title="Enlace no válido" subtitle="Ha caducado o ya se usó."><Link href="/forgot-password" className="text-accent underline">Pedir otro enlace</Link></AuthShell>;
  }
  return <AuthShell title="Elige una contraseña nueva"><ResetForm token={token} /></AuthShell>;
}
