import type { Metadata } from "next";

import { JarvisHUD } from "@/components/JarvisHUD";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Jarvis · Oficina Virtual Autónoma" };

export default function JarvisPage() {
  return <JarvisHUD />;
}
