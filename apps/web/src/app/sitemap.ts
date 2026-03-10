import type { MetadataRoute } from "next";
import { supportedLocales } from "@swimhub-scanner/i18n";

export const dynamic = "force-static";

const baseUrl = "https://scanner.swim-hub.app";

const routes = ["", "/login", "/privacy", "/terms", "/support"];

export default function sitemap(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [];

  for (const locale of supportedLocales) {
    for (const route of routes) {
      entries.push({
        url: `${baseUrl}/${locale}${route}`,
        lastModified: new Date(),
        changeFrequency: route === "" ? "monthly" : route === "/login" ? "monthly" : route === "/support" ? "monthly" : "yearly",
        priority: route === "" ? 1 : route === "/login" ? 0.7 : route === "/support" ? 0.5 : 0.3,
      });
    }
  }

  return entries;
}
