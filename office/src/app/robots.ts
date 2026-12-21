import type { MetadataRoute } from "next";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  const base = (process.env.PUBLIC_URL ?? "https://www.labs24k.com").replace(/\/$/, "");
  return { rules: [{ userAgent: "*", allow: "/", disallow: ["/app", "/admin", "/api", "/f/", "/invite", "/reset-password", "/verify-email"] }], sitemap: `${base}/sitemap.xml` };
}
