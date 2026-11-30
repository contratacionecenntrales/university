import type { Metadata } from "next";

import { AuthShell } from "@/components/platform/AuthForm";
import { ForgotForm } from "@/components/platform/PasswordForms";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Recuperar contraseña · ${BRAND.name}` };

export default function ForgotPage() {
  return <AuthShell title="¿Olvidaste tu contraseña?" subtitle="Te enviamos un enlace para elegir una nueva."><ForgotForm /></AuthShell>;
}
