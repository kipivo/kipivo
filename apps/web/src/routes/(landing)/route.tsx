import { usePreferences, useTranslations } from "@kipivo/i18n/web";
import { KipivoIcon } from "@kipivo/ui";
import { createFileRoute, Link, Outlet, useHydrated } from "@tanstack/react-router";
import { WebPreferences } from "../../components/web-preferences.js";

const githubUrl = "https://github.com/kipivo/kipivo";

export const Route = createFileRoute("/(landing)")({
  component: LandingLayout,
});

function LandingLayout() {
  const hydrated = useHydrated();
  const t = useTranslations("common");
  const preferences = usePreferences();

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="sticky top-0 z-30 border-b border-line/60 bg-canvas/80 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-2.5 px-5 py-3 sm:px-8 sm:py-3.5">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 rounded-full pr-1 text-[0.9375rem] font-semibold tracking-[-0.02em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <KipivoIcon size={26} />
            <span>Kipivo</span>
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
            <a
              href="#workflows"
              className="rounded-full px-3.5 py-1.5 text-[13px] font-medium text-secondary transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t("landing.navWorkflow")}
            </a>
            <a
              href="#architecture"
              className="rounded-full px-3.5 py-1.5 text-[13px] font-medium text-secondary transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t("landing.navArchitecture")}
            </a>
            <Link
              to="/device"
              className="rounded-full px-3.5 py-1.5 text-[13px] font-medium text-secondary transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t("landing.navDevice")}
            </Link>
            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full px-3.5 py-1.5 text-[13px] font-medium text-secondary transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t("landing.navGithub")}
            </a>
          </nav>

          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            <Link to="/login" className="btn-pill-sm">
              {t("landing.navSignIn")}
            </Link>
            <WebPreferences {...preferences} disabled={!hydrated} />
          </div>
        </div>
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-line bg-canvas">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-7 text-xs text-secondary sm:px-8">
          <div className="flex items-center gap-2.5">
            <KipivoIcon size={20} />
            <p>{t("landing.footerNote")}</p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-5">
            <Link
              to="/login"
              className="underline-offset-4 transition-colors hover:text-ink hover:underline"
            >
              {t("landing.navSignIn")}
            </Link>
            <Link
              to="/device"
              className="underline-offset-4 transition-colors hover:text-ink hover:underline"
            >
              {t("landing.navDevice")}
            </Link>
            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline-offset-4 transition-colors hover:text-ink hover:underline"
            >
              {t("landing.navGithub")}
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
