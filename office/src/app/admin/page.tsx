import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { AdminConsole } from "@/components/platform/AdminConsole";
import { PlatformBar } from "@/components/platform/PlatformBar";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Plataforma · ${BRAND.name}` };

export default async function AdminPage() {
  const me = await getMe();
  if (!me) redirect("/login?next=/admin");
  if (!me.user.superAdmin) notFound();
  return (<>{me.current && <PlatformBar me={me} active="admin" />}<AdminConsole /></>);
}
