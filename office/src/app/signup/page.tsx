import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthForm, AuthShell } from "@/components/platform/AuthForm";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Crear cuenta · ${BRAND.name}` };

export default async function SignupPage() {
  if (await getMe()) redirect("/app");
  return <AuthShell title="Crea tu cuenta" subtitle="14 días de prueba. Sin tarjeta."><AuthForm mode="signup" /></AuthShell>;
}
