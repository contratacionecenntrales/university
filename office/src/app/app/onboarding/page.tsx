import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Onboarding } from "@/components/platform/Onboarding";
import { PlatformBar } from "@/components/platform/PlatformBar";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Configura tu empresa · ${BRAND.name}` };

export default async function OnboardingPage() {
  const me = await getMe();
  if (!me) redirect("/login?next=/app/onboarding");
  if (me.current && (me.current.kind === "demo" || me.current.onboardingDone || !me.current.permissions.includes("configure"))) redirect("/app");
  return (<>{me.current && <PlatformBar me={me} active="onboarding" />}<Onboarding me={me} /></>);
}
