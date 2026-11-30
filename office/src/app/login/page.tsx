import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthForm, AuthShell } from "@/components/platform/AuthForm";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Entrar · ${BRAND.name}` };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await getMe()) redirect(next && next.startsWith("/") && !next.startsWith("//") ? next : "/app");
  return <AuthShell title="Entra en tu oficina" subtitle="Tu equipo de agentes te está esperando."><AuthForm mode="login" next={next} /></AuthShell>;
}
