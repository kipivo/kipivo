import { useTranslations } from "@kipivo/i18n/web";
import { useEffect, useState } from "react";
import alpinePeaksUrl from "../../assets/images/alpine-peaks.webp";

type SurfaceTab = "desktop" | "cli" | "background";

const cliSnippet = `pnpm dev models
git diff HEAD~1 | pnpm dev chat --project .`;

const tabOrder: readonly SurfaceTab[] = ["desktop", "cli", "background"];

const tabs: readonly {
  id: SurfaceTab;
  labelKey:
    | "landing.surfaces.tabDesktop"
    | "landing.surfaces.tabCli"
    | "landing.surfaces.tabBackground";
  titleKey:
    | "landing.surfaces.desktopTitle"
    | "landing.surfaces.cliTitle"
    | "landing.surfaces.backgroundTitle";
  bodyKey:
    | "landing.surfaces.desktopBody"
    | "landing.surfaces.cliBody"
    | "landing.surfaces.backgroundBody";
}[] = [
  {
    id: "desktop",
    labelKey: "landing.surfaces.tabDesktop",
    titleKey: "landing.surfaces.desktopTitle",
    bodyKey: "landing.surfaces.desktopBody",
  },
  {
    id: "cli",
    labelKey: "landing.surfaces.tabCli",
    titleKey: "landing.surfaces.cliTitle",
    bodyKey: "landing.surfaces.cliBody",
  },
  {
    id: "background",
    labelKey: "landing.surfaces.tabBackground",
    titleKey: "landing.surfaces.backgroundTitle",
    bodyKey: "landing.surfaces.backgroundBody",
  },
];

export function SurfacesShowcase() {
  const t = useTranslations("common");
  const [tab, setTab] = useState<SurfaceTab>("desktop");
  const [autoPlay, setAutoPlay] = useState(true);
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!autoPlay || paused) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const timer = window.setTimeout(() => {
      const nextIndex = (tabOrder.indexOf(tab) + 1) % tabOrder.length;
      const nextTab = tabOrder[nextIndex];
      if (nextTab) setTab(nextTab);
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [autoPlay, paused, tab]);

  function selectTab(next: SurfaceTab) {
    setAutoPlay(false);
    setTab(next);
  }

  async function copyCli() {
    setAutoPlay(false);
    try {
      await navigator.clipboard.writeText(cliSnippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section
      id="workflows"
      className="mx-auto w-full max-w-6xl scroll-mt-24 px-5 py-20 sm:px-8 sm:py-28"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="max-w-2xl">
        <h2 className="text-3xl font-semibold tracking-[-0.035em] text-balance sm:text-[2.65rem] sm:leading-[1.1]">
          {t("landing.surfacesHeading")}
        </h2>
      </div>

      {/* Panoramic Swiss Alps vista with a compact, crisp luminous floating card (Kestrel ratio) */}
      <div className="relative mt-10 grid min-h-[390px] place-items-center overflow-hidden rounded-[26px] border border-line bg-[#0d1624] p-5 sm:min-h-[470px] sm:p-12">
        <img
          src={alpinePeaksUrl}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full object-cover object-center transition-transform duration-700 ease-out"
          style={{
            transform:
              tab === "desktop"
                ? "scale(1.01)"
                : tab === "cli"
                  ? "scale(1.04) translateX(-1%)"
                  : "scale(1.06) translateX(1%)",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0b1526]/10 via-transparent to-[#090c14]/55"
        />

        <div
          key={tab}
          role="tabpanel"
          className="panel-enter relative w-full max-w-[27rem] rounded-2xl border border-white/60 bg-white/95 p-5 text-[#0f1115] shadow-[0_24px_70px_-18px_rgba(6,10,18,0.62)] backdrop-blur-md sm:p-6"
        >
          {tab === "desktop" && (
            <div className="grid gap-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-[11px] text-[#647082]">kipivo-desktop</p>
                  <p className="mt-1 text-[1.75rem] font-semibold tracking-[-0.03em] tabular-nums text-[#0f1115]">
                    3{" "}
                    <span className="text-sm font-normal text-[#647082]">
                      {t("landing.surfaces.tabDesktop")}
                    </span>
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700">
                  <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
                  Read-only
                </span>
              </div>

              <ul className="grid gap-2.5 border-t border-[#0f1115]/10 pt-3.5 text-xs">
                {[
                  { label: "Implement → Review → Verify", meta: "role handoff" },
                  { label: "Changes vs HEAD · 3 files", meta: "+64 -12" },
                  { label: "Terminal 1 · zsh", meta: "Ctrl+`" },
                  { label: "Device-code verification", meta: "⌘K" },
                ].map((row, index) => (
                  <li
                    key={row.label}
                    style={{ animationDelay: `${index * 95}ms` }}
                    className="step-pop flex items-center justify-between gap-3"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-emerald-500 text-[10px] font-bold text-white">
                        ✓
                      </span>
                      <span className="truncate font-medium text-[#1e293b]">{row.label}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-[#647082]">
                      {row.meta}
                    </span>
                  </li>
                ))}
              </ul>

              <p className="border-t border-[#0f1115]/10 pt-3 text-[11px] text-[#647082]">
                {t("landing.surfaces.desktopPoint1")}
              </p>
            </div>
          )}

          {tab === "cli" && (
            <div className="grid gap-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-[11px] text-[#647082]">kipivo-cli</p>
                  <p className="mt-0.5 text-base font-semibold tracking-tight text-[#0f1115]">
                    {t("landing.surfaces.cliTitle")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyCli()}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full border border-[#0f1115]/15 bg-[#f8fafc] px-3 text-xs font-medium text-[#0f1115] transition-colors hover:bg-[#eef2f6] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284c7]"
                >
                  {copied ? t("landing.surfaces.cliCopied") : t("landing.surfaces.cliCopy")}
                </button>
              </div>

              <div className="overflow-hidden rounded-xl bg-[#0b0e14] p-3.5 font-mono text-[11.5px] leading-6 text-[#e5e9f0]">
                <pre className="overflow-x-auto">
                  <code>
                    <span className="text-[#64748b]">$ </span>
                    <span className="text-white">pnpm dev models</span>
                    {"\n"}
                    <span className="text-[#64748b]">$ </span>
                    <span className="text-[#38bdf8]">
                      git diff HEAD~1 | pnpm dev chat --project .
                    </span>
                    {"\n"}
                    <span className="text-emerald-400">
                      {"  "}✓ read-only session · 0 direct writes
                    </span>
                  </code>
                </pre>
              </div>

              <p className="text-[11px] leading-relaxed text-[#647082]">
                {t("landing.surfaces.cliBody")}
              </p>
            </div>
          )}

          {tab === "background" && (
            <div className="grid gap-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-[11px] text-[#647082]">kipivo-daemon · sqlite</p>
                  <p className="mt-0.5 text-base font-semibold tracking-tight text-[#0f1115]">
                    {t("landing.surfaces.backgroundTitle")}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/25 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-700">
                  <span className="size-1.5 animate-pulse rounded-full bg-sky-500" />
                  SQLite
                </span>
              </div>

              <ul className="grid gap-2.5 border-t border-[#0f1115]/10 pt-3.5">
                {(
                  [
                    {
                      title: "landing.surfaces.job1Title",
                      status: "landing.surfaces.job1Status",
                      dot: "bg-emerald-500",
                    },
                    {
                      title: "landing.surfaces.job2Title",
                      status: "landing.surfaces.job2Status",
                      dot: "bg-sky-500 animate-pulse",
                    },
                    {
                      title: "landing.surfaces.job3Title",
                      status: "landing.surfaces.job3Status",
                      dot: "bg-[#94a3b8]",
                    },
                  ] as const
                ).map((job, index) => (
                  <li
                    key={job.title}
                    style={{ animationDelay: `${index * 95}ms` }}
                    className="step-pop flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#0f1115]/8 bg-[#f8fafc] px-3 py-2.5"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`size-2 shrink-0 rounded-full ${job.dot}`}
                        aria-hidden="true"
                      />
                      <span className="text-xs font-medium text-[#0f1115]">{t(job.title)}</span>
                    </span>
                    <span className="font-mono text-[10.5px] tabular-nums text-[#647082]">
                      {t(job.status)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {/* Hairline-top interactive tab strip with sweeping progress bar */}
      <div
        role="tablist"
        aria-label={t("landing.surfacesHeading")}
        className="mt-8 grid grid-cols-3 gap-3 sm:gap-7"
      >
        {tabs.map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => selectTab(item.id)}
              className={`group relative cursor-pointer pt-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                selected ? "text-ink" : "text-secondary hover:text-ink"
              }`}
            >
              <span
                aria-hidden="true"
                className="absolute inset-x-0 top-0 h-[1.5px] bg-line transition-colors group-hover:bg-ink/25"
              />
              {selected && (
                <span
                  key={`${tab}-${autoPlay ? "auto" : "manual"}`}
                  aria-hidden="true"
                  className={`absolute inset-x-0 top-0 h-[2px] bg-ink dark:bg-white ${
                    autoPlay && !paused ? "tab-progress-bar" : ""
                  }`}
                />
              )}
              <span className="block text-xs font-medium sm:text-sm">{t(item.labelKey)}</span>
              <span
                className={`mt-1.5 hidden text-xs leading-relaxed sm:block ${
                  selected ? "text-secondary" : "text-secondary/65"
                }`}
              >
                {t(item.bodyKey)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
