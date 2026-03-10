import Link from "next/link";
import { i18nResources, defaultLocale } from "@swimhub-scanner/i18n";

export default function NotFound() {
  const t = i18nResources[defaultLocale].translation;

  return (
    <div className="min-h-dvh flex items-center justify-center px-4">
      <div className="text-center">
        <h1 className="text-6xl font-bold text-muted-foreground">{t.notFound.title}</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          {t.notFound.message}
        </p>
        <Link
          href={`/${defaultLocale}`}
          className="mt-6 inline-block px-6 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors"
        >
          {t.notFound.home}
        </Link>
      </div>
    </div>
  );
}
