import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PlatformBar } from "@/components/platform/PlatformBar";
import { Settings } from "@/components/platform/Settings";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Ajustes · ${BRAND.name}` };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const me = await getMe();
  if (!me) redirect("/login?next=/app/settings");
  if (!me.current) redirect("/app/onboarding");
  const { tab } = await searchParams;
  return (<><PlatformBar me={me} active="settings" /><Settings me={me} initialTab={tab} /></>);
}
