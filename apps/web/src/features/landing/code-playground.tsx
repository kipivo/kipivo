import { useTranslations } from "@kipivo/i18n/web";
import { useHydrated } from "@tanstack/react-router";
import { useEffect, useState } from "react";

type ExampleId = "pipe" | "daemon" | "config";

const examples = {
  pipe: {
    file: "review.sh",
    lang: "sh · UTF-8",
    prompt: 'git diff --staged | kipivo ask "Review these changes"',
    lines: [
      { text: "# Check saved connections", tone: "comment" },
      { text: "kipivo provider list", tone: "plain" },
      { text: "", tone: "plain" },
      { text: "# Review the diff before sending it to your model", tone: "comment" },
      { text: 'git diff --staged | kipivo ask "Review these changes"', tone: "highlight" },
    ],
    responseKey: "landing.playground.pipeResult",
  },
  daemon: {
    file: "service.sh",
    lang: "sh · CLI",
    prompt: "kipivo tasks --port 4864 list",
    lines: [
      { text: "# Terminal 1", tone: "comment" },
      { text: "kipivo serve --port 4864", tone: "plain" },
      { text: "# Terminal 2, same profile", tone: "comment" },
      { text: 'kipivo tasks --port 4864 create --title "Check i18n" \\', tone: "highlight" },
      { text: '  --prompt "Verify placeholders across en and zh-CN"', tone: "highlight" },
      { text: "kipivo tasks --port 4864 list", tone: "plain" },
    ],
    responseKey: "landing.playground.queueResult",
  },
  config: {
    file: "connect.sh",
    lang: "sh · CLI",
    prompt: "kipivo provider list",
    lines: [
      { text: "# Read the key from a private file", tone: "comment" },
      { text: "kipivo provider add --name Work \\", tone: "highlight" },
      { text: "  --model your-model --base-url https://api.example.com/v1 \\", tone: "plain" },
      { text: '  --api-key-stdin < "$HOME/.config/model/key"', tone: "highlight" },
      { text: "kipivo config set --default-source Work", tone: "plain" },
      { text: "kipivo provider list", tone: "plain" },
    ],
    responseKey: "landing.playground.configResult",
  },
} as const;

const exampleTabs = [
  {
    id: "pipe",
    titleKey: "landing.playground.tabPipe",
    descKey: "landing.playground.tabPipeDesc",
  },
  {
    id: "daemon",
    titleKey: "landing.playground.tabDaemon",
    descKey: "landing.playground.tabDaemonDesc",
  },
  {
    id: "config",
    titleKey: "landing.playground.tabConfig",
    descKey: "landing.playground.tabConfigDesc",
  },
] as const;

export function CodePlayground() {
  const t = useTranslations("common");
  const hydrated = useHydrated();
  const [selected, setSelected] = useState<ExampleId>("pipe");
  const [runNonce, setRunNonce] = useState(0);
  const [visibleChars, setVisibleChars] = useState(Infinity);
  const [streaming, setStreaming] = useState(false);

  const current = examples[selected];
  const response = t(current.responseKey);

  useEffect(() => {
    if (runNonce === 0) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setVisibleChars(response.length);
      setStreaming(false);
      return;
    }
    setVisibleChars(0);
    setStreaming(true);
    let count = 0;
    const timer = window.setInterval(() => {
      count += 4;
      if (count >= response.length) {
        setVisibleChars(response.length);
        setStreaming(false);
        window.clearInterval(timer);
      } else {
        setVisibleChars(count);
      }
    }, 18);
    return () => window.clearInterval(timer);
  }, [response, runNonce]);

  function switchTab(id: ExampleId) {
    setSelected(id);
    setRunNonce((n) => n + 1);
  }

  return (
    <section className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8 sm:py-28">
      <div className="max-w-2xl">
        <h2 className="text-3xl font-semibold tracking-[-0.035em] text-balance sm:text-[2.65rem] sm:leading-[1.1]">
          {t("landing.playground.heading")}
        </h2>
        <p className="mt-4 text-sm leading-relaxed text-secondary text-pretty sm:text-base">
          {t("landing.playground.lead")}
        </p>
      </div>

      {/* Hairline-top interactive mode selector */}
      <div className="mt-10 grid grid-cols-3 gap-3 sm:gap-6">
        {exampleTabs.map((item) => {
          const active = item.id === selected;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              disabled={!hydrated}
              onClick={() => switchTab(item.id)}
              className={`cursor-pointer border-t-2 pt-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                active
                  ? "border-accent text-ink"
                  : "border-line text-secondary hover:border-ink/30 hover:text-ink"
              }`}
            >
              <span className="block text-xs font-semibold sm:text-sm">{t(item.titleKey)}</span>
              <span className="mt-1 hidden text-xs leading-relaxed text-secondary sm:block">
                {t(item.descKey)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Dual-pane syntax editor + live streaming output (inspired by Kestrel) */}
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {/* Left: Code / Command Editor */}
        <div className="specular-frame flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border border-line bg-[#0c0e13] text-[#e5e9f0] shadow-[0_18px_48px_-24px_rgba(0,0,0,0.65)]">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
              <div className="flex items-center gap-2 font-mono text-xs text-[#cbd5e1]">
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                  CLI
                </span>
                <span>{current.file}</span>
              </div>
              <button
                type="button"
                disabled={!hydrated}
                onClick={() => setRunNonce((n) => n + 1)}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 text-xs font-medium text-white transition-[background-color,transform] hover:bg-white/18 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 12 12"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M2.5 1.8 10 6l-7.5 4.2V1.8Z" />
                </svg>
                <span>{t("landing.playground.run")}</span>
              </button>
            </div>

            <pre className="overflow-x-auto py-4 font-mono text-[12px] leading-7 tabular-nums">
              <code>
                {current.lines.map((line, index) => (
                  <span
                    key={`${selected}-${index}`}
                    className={`flex gap-4 px-4 ${
                      line.tone === "highlight"
                        ? "border-l-2 border-sky-400 bg-sky-500/10 pl-[14px] text-[#f8fafc]"
                        : line.tone === "comment"
                          ? "text-[#64748b]"
                          : "text-[#cbd5e1]"
                    }`}
                  >
                    <span className="w-4 shrink-0 select-none text-right text-[#475569]">
                      {index + 1}
                    </span>
                    <span className="whitespace-pre">{line.text || " "}</span>
                  </span>
                ))}
              </code>
            </pre>
          </div>

          <div className="flex items-center justify-between border-t border-white/10 px-4 py-2 font-mono text-[11px] text-[#64748b]">
            <span>{current.lang}</span>
            <span className="inline-flex items-center gap-1.5 text-emerald-400">
              <span className="size-1.5 rounded-full bg-emerald-400" />
              {t("landing.playground.localProfile")}
            </span>
          </div>
        </div>

        {/* Right: Live Streaming Output */}
        <div className="specular-frame flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border border-line bg-[#0c0e13] text-[#e5e9f0] shadow-[0_18px_48px_-24px_rgba(0,0,0,0.65)]">
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
              <span className="text-xs font-medium text-[#cbd5e1]">
                {t("landing.playground.responseTitle")}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 font-mono text-[11px] ${
                  streaming ? "text-sky-400" : "text-emerald-400"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${
                    streaming ? "animate-pulse bg-sky-400" : "bg-emerald-400"
                  }`}
                />
                <span>
                  {streaming ? t("landing.playground.running") : t("landing.playground.done")}
                </span>
              </span>
            </div>

            <div className="p-5">
              <div className="inline-block max-w-full rounded-xl border border-white/10 bg-white/[0.05] px-3.5 py-2 font-mono text-xs text-[#cbd5e1]">
                {current.prompt}
              </div>

              <p className="mt-4 min-h-[5.5rem] text-sm leading-relaxed text-[#e2e8f0]">
                {response.slice(0, visibleChars)}
                {streaming && (
                  <span
                    aria-hidden="true"
                    className="stream-caret ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-sky-400"
                  />
                )}
              </p>
            </div>
          </div>

          <dl className="grid grid-cols-3 gap-2 border-t border-white/10 bg-white/[0.02] px-5 py-3.5">
            <div>
              <dt className="text-[11px] text-[#64748b]">
                {t("landing.playground.metricModeLabel")}
              </dt>
              <dd className="mt-0.5 text-sm font-semibold text-white">
                {t("landing.playground.metricModeValue")}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[#64748b]">
                {t("landing.playground.metricWritesLabel")}
              </dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-emerald-400">
                {t("landing.playground.metricWritesValue")}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[#64748b]">
                {t("landing.playground.metricBoundaryLabel")}
              </dt>
              <dd className="mt-0.5 text-sm font-semibold text-white">
                {t("landing.playground.metricBoundaryValue")}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}
