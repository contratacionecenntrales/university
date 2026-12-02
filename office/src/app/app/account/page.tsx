import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Account } from "@/components/platform/Account";
import { PlatformBar } from "@/components/platform/PlatformBar";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Mi cuenta · ${BRAND.name}` };

export default async function AccountPage() {
  const me = await getMe();
  if (!me) redirect("/login?next=/app/account");
  return (<>{me.current && <PlatformBar me={me} active="settings" />}<Account me={me} /></>);
}
