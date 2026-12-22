import { useTranslations } from "@kipivo/i18n/web";
import { KipivoIcon } from "@kipivo/ui";
import { Link } from "@tanstack/react-router";
import alpineDuskUrl from "../../assets/images/alpine-dusk.webp";
import alpinePeaksUrl from "../../assets/images/alpine-peaks.webp";
import { BoundaryBand } from "./boundary-band.js";
import { CodePlayground } from "./code-playground.js";
import { SurfacesShowcase } from "./surfaces-showcase.js";
import { WorkbenchDemo } from "./workbench-demo.js";

const githubUrl = "https://github.com/kipivo/kipivo";

const pillars = [
  {
    title: "landing.pillars.modelsTitle",
    body: "landing.pillars.modelsBody",
    icon: "M4 7h10M18 7h2M14 5v4M4 17h4M12 17h8M8 15v4M4 12h7M15 12h5M11 10v4",
  },
  {
    title: "landing.pillars.permissionsTitle",
    body: "landing.pillars.permissionsBody",
    icon: "M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6l-7-3Zm-2.5 9.2 1.8 1.8 3.6-3.8",
  },
  {
    title: "landing.pillars.backgroundTitle",
    body: "landing.pillars.backgroundBody",
    icon: "M4 6h16v12H4zM8 10l2.5 2L8 14m4.5 0H16",
  },
  {
    title: "landing.pillars.privacyTitle",
    body: "landing.pillars.privacyBody",
    icon: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5zM12 14.5v2",
  },
] as const;

export function Landing() {
  const t = useTranslations("common");

  return (
    <div className="w-full overflow-x-clip">
      {/* Centered atmospheric hero + spacious luminous product stage */}
      <section className="relative isolate overflow-hidden pt-14 pb-16 sm:pt-22 sm:pb-24 lg:pt-26">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="web-backdrop-glow absolute inset-0" />
          <img
            src={alpineDuskUrl}
            alt=""
            className="absolute inset-x-0 top-[26%] h-[58%] w-full object-cover object-center opacity-[0.16] [mask-image:linear-gradient(to_bottom,transparent_0%,black_32%,black_68%,transparent_100%)] dark:opacity-[0.3]"
          />
        </div>

        <div className="mx-auto flex w-full max-w-6xl flex-col items-center px-5 sm:px-8">
          <h1 className="hero-enter max-w-4xl text-center text-[2.25rem] leading-[1.05] font-semibold tracking-[-0.04em] text-balance sm:text-[3.5rem] lg:text-[4.35rem]">
            {t("landing.heroTitle")}
          </h1>
          <p
            style={{ animationDelay: "70ms" }}
            className="hero-enter mt-5 max-w-2xl text-center text-base leading-relaxed text-secondary text-pretty sm:text-[1.0625rem]"
          >
            {t("landing.heroLead")}
          </p>

          <div
            style={{ animationDelay: "140ms" }}
            className="hero-enter mt-8 flex flex-wrap items-center justify-center gap-3"
          >
            <Link to="/login" className="btn-primary group">
              <span>{t("signIn")}</span>
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="transition-transform duration-150 group-hover:translate-x-0.5"
              >
                <path d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
            </Link>
            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary group"
            >
              <span>{t("landing.secondaryAction")}</span>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="text-secondary transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-ink"
              >
                <path d="M7 17 17 7M9 7h8v8" />
              </svg>
            </a>
          </div>

          <p
            style={{ animationDelay: "200ms" }}
            className="hero-enter mt-6 text-center text-xs text-secondary"
          >
            {t("landing.heroHint")}
          </p>

          <div style={{ animationDelay: "240ms" }} className="hero-enter mt-8 w-full sm:mt-10">
            <WorkbenchDemo />
          </div>
        </div>
      </section>

      {/* Panoramic Swiss Alps workflow stage + auto-advancing hairline tabs */}
      <SurfacesShowcase />

      {/* Interactive glowing Rust boundary node-graph */}
      <BoundaryBand />

      {/* Interactive CLI & runtime streaming playground */}
      <CodePlayground />

      {/* Borderless 4-column engineering specs */}
      <section className="mx-auto w-full max-w-6xl border-t border-line px-5 py-20 sm:px-8 sm:py-28">
        <div className="max-w-2xl">
          <h2 className="text-3xl font-semibold tracking-[-0.035em] text-balance sm:text-[2.25rem] sm:leading-[1.14]">
            {t("landing.pillarsHeading")}
          </h2>
        </div>

        <dl className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {pillars.map((pillar) => (
            <div key={pillar.title} className="grid content-start gap-3">
              <div className="text-accent">
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={pillar.icon} />
                </svg>
              </div>
              <dt className="text-[0.9375rem] font-semibold tracking-tight text-ink">
                {t(pillar.title)}
              </dt>
              <dd className="text-sm leading-relaxed text-secondary text-pretty">
                {t(pillar.body)}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Panoramic alpine horizon closing banner */}
      <section className="mx-auto w-full max-w-6xl px-5 pb-20 sm:px-8 sm:pb-24">
        <div className="relative overflow-hidden rounded-[26px] border border-line bg-[#0d1522] px-6 py-14 text-center text-white sm:px-12 sm:py-20">
          <img
            src={alpinePeaksUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full object-cover object-center opacity-55"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#090d16]/70 via-[#090d16]/60 to-[#090a0d]/88"
          />

          <div className="relative mx-auto flex max-w-2xl flex-col items-center">
            <div className="grid size-12 place-items-center rounded-2xl border border-white/15 bg-white/10 backdrop-blur-md">
              <KipivoIcon size={28} className="[&_path.fill-ink]:fill-white" />
            </div>
            <h2 className="mt-5 text-2xl font-semibold tracking-[-0.03em] text-balance text-white sm:text-4xl sm:leading-[1.12]">
              {t("landing.closingHeading")}
            </h2>
            <p className="mt-3.5 max-w-xl text-sm leading-relaxed text-white/75 text-pretty sm:text-base">
              {t("landing.closingBody")}
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/login"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-gradient-to-b from-white to-[#e7ecf3] px-6 py-2.5 text-sm font-medium text-[#090a0d] shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_10px_28px_-8px_rgba(0,0,0,0.65)] transition-[transform,filter] duration-150 hover:-translate-y-px hover:brightness-105 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <span>{t("landing.accountAction")}</span>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14m-6-6 6 6-6 6" />
                </svg>
              </Link>
              <Link
                to="/device"
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/25 bg-white/10 px-5.5 py-2.5 text-sm font-medium text-white backdrop-blur-md transition-[background-color,border-color,transform] duration-150 hover:-translate-y-px hover:border-white/40 hover:bg-white/16 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {t("landing.deviceAction")}
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
