import { redirect } from "next/navigation";

import { OfficeApp } from "@/components/OfficeApp";
import { PlatformBar } from "@/components/platform/PlatformBar";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";

export default async function AppPage() {
  const me = await getMe();
  if (!me) redirect("/login?next=/app");
  if (!me.current) redirect("/app/onboarding");
  // Empresa real recién creada: primero el asistente de alta (perfil y conexiones)
  if (me.current.kind === "live" && !me.current.onboardingDone && me.current.permissions.includes("configure")) redirect("/app/onboarding");
  return (
    <>
      <PlatformBar me={me} />
      <OfficeApp />
    </>
  );
}
