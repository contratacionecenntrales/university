import type { Metadata, Viewport } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Oficina Virtual Autónoma",
  description: "Centro de operaciones de agentes de IA: captación, outreach, llamadas y agendado 24/7.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#080c14" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
