import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { JarvisHUD } from "@/components/JarvisHUD";
import { BRAND } from "@/lib/brand";
import { getMe } from "@/platform/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Jarvis · ${BRAND.name}` };

export default async function JarvisPage() {
  if (!(await getMe())) redirect("/login?next=/app/jarvis");
  return <JarvisHUD />;
}
