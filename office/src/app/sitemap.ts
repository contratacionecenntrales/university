import type { MetadataRoute } from "next";

import { landingCities, landingPath, landingSectors } from "@/campaigns/landing";

export const dynamic = "force-dynamic";

/** Mapa del sitio: páginas comerciales y una por sector y ciudad. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = (process.env.PUBLIC_URL ?? "https://www.labs24k.com").replace(/\/$/, "");
  const pages = ["/", "/pricing", "/oficina-virtual"].map((p) => ({ url: `${base}${p}`, changeFrequency: "weekly" as const, priority: p === "/" ? 1 : 0.8 }));
  const cities = landingCities();
  for (const s of landingSectors()) for (const c of cities) pages.push({ url: `${base}${landingPath(s.key, c.slug)}`, changeFrequency: "weekly", priority: 0.6 });
  return pages;
}
