import { useTranslations } from "@kipivo/i18n/web";
import { KipivoIcon } from "@kipivo/ui";
import { useState } from "react";
import alpinePeaksUrl from "../../assets/images/alpine-peaks.webp";

type SourceId = "builtin" | "codex" | "pi" | "acp";
type PermissionId = "readOnly" | "workspace" | "full";
type PatchState = "pending" | "applied" | "rejected";

const sources = [
  {
    id: "builtin",
    labelKey: "landing.demo.sourceBuiltin",
    noteKey: "landing.demo.sourceNoteBuiltin",
    model: "deepseek-flash",
    tag: "Node",
    icon: "M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm0 9 8-4.5M12 12v9M12 12 4 7.5",
  },
  {
    id: "codex",
    labelKey: "landing.demo.sourceCodex",
    noteKey: "landing.demo.sourceNoteCodex",
    model: "codex-5.4",
    tag: "CLI",
    icon: "M4 6h16v12H4zM8 10l2.5 2L8 14m4.5 0H16",
  },
  {
    id: "pi",
    labelKey: "landing.demo.sourcePi",
    noteKey: "landing.demo.sourceNotePi",
    model: "claude-sonnet · high",
    tag: "RPC",
    icon: "M6 6h12M9 6v12M15 6v9a3 3 0 0 0 3 3",
  },
  {
    id: "acp",
    labelKey: "landing.demo.sourceAcp",
    noteKey: "landing.demo.sourceNoteAcp",
    model: "acp-local",
    tag: "stdio",
    icon: "M8 7h8M6 12h12M9 17h6M4 7h.01M20 7h.01M4 17h.01M20 17h.01",
  },
] as const;

const permissions = [
  {
    id: "readOnly",
    labelKey: "landing.demo.permReadOnly",
    noteKey: "landing.demo.permNoteReadOnly",
    dotClass: "bg-emerald-500",
    badgeClass: "border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  },
  {
    id: "workspace",
    labelKey: "landing.demo.permWorkspace",
    noteKey: "landing.demo.permNoteWorkspace",
    dotClass: "bg-amber-500",
    badgeClass: "border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  },
  {
    id: "full",
    labelKey: "landing.demo.permFull",
    noteKey: "landing.demo.permNoteFull",
    dotClass: "bg-rose-500",
    badgeClass: "border-rose-500/25 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  },
] as const;

const steps = [
  { key: "landing.demo.stepSearch", time: "0.4s" },
  { key: "landing.demo.stepRead", time: "0.7s" },
  { key: "landing.demo.stepCheck", time: "1.3s" },
] as const;

export function WorkbenchDemo() {
  const t = useTranslations("common");
  const [source, setSource] = useState<SourceId>("builtin");
  const [permission, setPermission] = useState<PermissionId>("readOnly");
  const [stepsOpen, setStepsOpen] = useState(false);
  const [patchState, setPatchState] = useState<PatchState>("pending");

  const activeSource = sources.find((item) => item.id === source) ?? sources[0];
  const activePermission = permissions.find((item) => item.id === permission) ?? permissions[0];

  const patchStatusLabel =
    patchState === "applied"
      ? t("landing.demo.patchApplied")
      : patchState === "rejected"
        ? t("landing.demo.patchRejected")
        : t("landing.demo.patchPending");

  return (
    <figure className="mx-auto w-full min-w-0 max-w-5xl">
      {/* Crisp luminous floating app window (light-elevated card even on dark backdrop for Kestrel-caliber contrast) */}
      <div className="specular-frame overflow-hidden rounded-[22px] border border-black/10 bg-[#ffffff] text-[#0f1115] shadow-[0_2px_6px_rgba(15,17,21,0.06),0_32px_90px_-24px_rgba(0,0,0,0.32)] dark:border-white/15 dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_36px_100px_-20px_rgba(0,0,0,0.92)]">
        <div className="grid md:grid-cols-[15rem_minmax(0,1fr)]">
          {/* App sidebar */}
          <aside className="flex flex-col justify-between gap-4 border-b border-[#0f1115]/10 bg-[#f6f7f9] p-4 md:border-r md:border-b-0 md:p-4.5">
            <div className="grid gap-4">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="grid size-6 shrink-0 place-items-center rounded-md bg-[#0f1115]">
                    <KipivoIcon size={15} className="[&_path.fill-ink]:fill-white" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold leading-tight text-[#0f1115]">
                      Kipivo
                    </p>
                    <p className="truncate font-mono text-[10px] text-[#647082]">
                      {t("landing.demo.folder")}
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#0f1115]/10 bg-white px-2 py-0.5 text-[10px] font-medium text-[#475467] md:hidden">
                  <span className={`size-1.5 rounded-full ${activePermission.dotClass}`} />
                  {t(activePermission.labelKey)}
                </span>
              </div>

              {/* Simulated command palette bar */}
              <div className="hidden items-center justify-between rounded-lg border border-[#0f1115]/10 bg-white px-2.5 py-1.5 text-[11px] text-[#647082] md:flex">
                <span className="inline-flex items-center gap-1.5">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                  <span>Search</span>
                </span>
                <kbd className="rounded bg-[#f1f3f6] px-1.5 py-0.5 font-mono text-[10px] text-[#475467]">
                  ⌘K
                </kbd>
              </div>

              <div
                role="group"
                aria-label={t("landing.demo.sourcesLabel")}
                className="grid gap-1.5"
              >
                <p className="px-2 text-[10px] font-medium uppercase tracking-wider text-[#7a8494]">
                  {t("landing.demo.sourcesLabel")}
                </p>
                <div className="flex flex-wrap gap-1 md:grid md:gap-1">
                  {sources.map((item) => {
                    const selected = item.id === source;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSource(item.id)}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284c7] ${
                          selected
                            ? "bg-[#0f1115] text-white shadow-[0_2px_6px_rgba(15,17,21,0.18)]"
                            : "text-[#475467] hover:bg-[#0f1115]/[0.05] hover:text-[#0f1115]"
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className={selected ? "text-[#38bdf8]" : "text-[#7a8494]"}
                          >
                            <path d={item.icon} />
                          </svg>
                          <span>{t(item.labelKey)}</span>
                        </span>
                        <span
                          className={`hidden font-mono text-[10px] md:inline ${
                            selected ? "text-white/65" : "text-[#8a94a6]"
                          }`}
                        >
                          {item.tag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                role="group"
                aria-label={t("landing.demo.permissionsLabel")}
                className="grid gap-1.5"
              >
                <p className="px-2 text-[10px] font-medium uppercase tracking-wider text-[#7a8494]">
                  {t("landing.demo.permissionsLabel")}
                </p>
                <div className="flex flex-wrap gap-1 md:grid md:gap-1">
                  {permissions.map((item) => {
                    const selected = item.id === permission;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setPermission(item.id)}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284c7] ${
                          selected
                            ? "bg-white text-[#0f1115] shadow-[0_0_0_1px_rgba(15,17,21,0.12),0_1px_2px_rgba(15,17,21,0.06)]"
                            : "text-[#475467] hover:bg-[#0f1115]/[0.05] hover:text-[#0f1115]"
                        }`}
                      >
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${item.dotClass}`}
                          aria-hidden="true"
                        />
                        <span>{t(item.labelKey)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="hidden border-t border-[#0f1115]/10 pt-3 text-[11px] text-[#647082] md:grid md:gap-1">
              <span>{t("landing.heroFact1")}</span>
              <span>{t("landing.heroFact2")}</span>
              <span>{t("landing.heroFact3")}</span>
            </div>
          </aside>

          {/* Main luminous workspace canvas */}
          <div className="min-w-0 bg-white p-4 sm:p-6">
            {/* Alpine-lit session banner (like Kestrel's hero deployment card) */}
            <div
              key={`${source}-${permission}`}
              className="panel-enter relative overflow-hidden rounded-2xl border border-[#0f1115]/10 bg-[#f8fafc] p-4 sm:p-5"
            >
              <img
                src={alpinePeaksUrl}
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 h-full w-3/5 object-cover object-center opacity-50 [mask-image:linear-gradient(to_left,black_25%,transparent_96%)]"
              />
              <div className="relative flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#0284c7]">
                      {activeSource.model}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                        permission === "readOnly"
                          ? "border-emerald-500/30 bg-emerald-50 text-emerald-700"
                          : permission === "workspace"
                            ? "border-amber-500/30 bg-amber-50 text-amber-800"
                            : "border-rose-500/30 bg-rose-50 text-rose-700"
                      }`}
                    >
                      <span
                        className={`size-1.5 rounded-full ${activePermission.dotClass}`}
                        aria-hidden="true"
                      />
                      {t(activePermission.labelKey)}
                    </span>
                  </div>
                  <p className="mt-2 max-w-lg text-xs font-medium leading-relaxed text-[#0f1115]">
                    {t(activeSource.noteKey)}
                  </p>
                  <p className="mt-1 max-w-lg text-xs leading-relaxed text-[#526072]">
                    {t(activePermission.noteKey)}
                  </p>
                </div>
              </div>
            </div>

            {/* Live transcript and single-file diff gate */}
            <div className="mt-5 grid gap-4">
              <div className="ml-auto max-w-[90%] rounded-2xl border border-[#0f1115]/10 bg-[#f4f6f9] px-4 py-2.5 text-[13px] leading-relaxed text-[#0f1115] sm:max-w-[80%]">
                {t("landing.demo.prompt")}
              </div>

              <div className="grid min-w-0 gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    aria-expanded={stepsOpen}
                    onClick={() => setStepsOpen((open) => !open)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#0f1115]/12 bg-[#f8fafc] px-3 py-1 font-medium text-[#475467] transition-colors hover:border-[#0f1115]/25 hover:text-[#0f1115] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284c7]"
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className={`transition-transform duration-200 ${stepsOpen ? "rotate-90" : ""}`}
                    >
                      <path d="M6 3.5 10.5 8 6 12.5" />
                    </svg>
                    <span>{t("landing.demo.timelineSummary")}</span>
                  </button>
                </div>

                {stepsOpen && (
                  <ol className="grid gap-1.5 rounded-xl border border-[#0f1115]/10 bg-[#f8fafc] px-3.5 py-2.5 font-mono text-[11px] text-[#475467]">
                    {steps.map((step, index) => (
                      <li
                        key={step.key}
                        style={{ animationDelay: `${index * 70}ms` }}
                        className="step-pop flex items-center justify-between gap-2.5"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="grid size-4 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-600">
                            ✓
                          </span>
                          <span className="min-w-0 truncate text-[#0f1115]">{t(step.key)}</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-[#7a8494]">{step.time}</span>
                      </li>
                    ))}
                  </ol>
                )}

                <p className="text-[13px] leading-relaxed text-[#344054] sm:text-sm">
                  {t("landing.demo.reply")}
                </p>

                {/* Crisp dark-code single-file diff proposal card */}
                <div className="min-w-0 overflow-hidden rounded-xl border border-[#0f1115]/12 bg-[#0d1016] text-[#e5e9f0] shadow-[0_8px_24px_-14px_rgba(15,17,21,0.35)]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2">
                    <span className="min-w-0 truncate font-mono text-[11px] text-[#e5e9f0]">
                      {t("landing.demo.patchFile")}
                    </span>
                    <span
                      key={patchState}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        patchState === "applied"
                          ? "approve-pulse bg-emerald-500/20 text-emerald-300"
                          : patchState === "rejected"
                            ? "bg-white/10 text-[#98a2b3]"
                            : "bg-sky-500/20 text-sky-300"
                      }`}
                    >
                      {patchStatusLabel}
                    </span>
                  </div>

                  <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[11.5px] leading-[1.68] tabular-nums">
                    <code className="block">
                      <span className="block text-[#667085]">@@ -238,5 +238,9 @@</span>
                      <span className="block text-[#98a2b3]">
                        {"  "}let dir = root.join(owner);
                      </span>
                      <span className="block -mx-3.5 bg-emerald-500/14 px-3.5 text-emerald-300">
                        {"  "}+let _lock = lock_owner(&amp;lock_path)?;
                      </span>
                      <span className="block -mx-3.5 bg-emerald-500/14 px-3.5 text-emerald-300">
                        {"  "}+match check_dir(&amp;dir, PRIVATE_MODE_MASK) {"{"}
                      </span>
                      <span className="block -mx-3.5 bg-rose-500/15 px-3.5 text-rose-300">
                        {"  "}-match check_dir(&amp;dir, PROFILE_MODE_MASK) {"{"}
                      </span>
                    </code>
                  </pre>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#121620] px-3.5 py-2.5">
                    {patchState === "pending" ? (
                      <>
                        <span className="text-[11px] text-[#98a2b3]">{t("landing.heroFact3")}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPatchState("rejected")}
                            className="inline-flex h-8 cursor-pointer items-center rounded-full px-3 text-xs font-medium text-[#98a2b3] transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                          >
                            {t("landing.demo.patchReject")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPatchState("applied")}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-gradient-to-b from-white to-[#e6ebf2] px-3.5 text-xs font-medium text-[#090a0d] shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_2px_8px_rgba(0,0,0,0.4)] transition-[transform,filter] hover:brightness-105 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                          >
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.1"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
                            </svg>
                            <span>{t("landing.demo.patchApprove")}</span>
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p
                          role="status"
                          className="panel-enter min-w-0 flex-1 text-xs leading-relaxed text-[#cbd5e1]"
                        >
                          {patchState === "applied"
                            ? t("landing.demo.patchAppliedNote", {
                                mode: t(activePermission.labelKey),
                              })
                            : t("landing.demo.patchRejectedNote")}
                        </p>
                        <button
                          type="button"
                          onClick={() => setPatchState("pending")}
                          className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full px-3 text-xs font-medium text-white underline decoration-white/30 underline-offset-4 transition-colors hover:bg-white/10 hover:decoration-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                        >
                          {t("landing.demo.patchReset")}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <figcaption className="mt-3.5 text-center text-xs text-secondary">
        {t("landing.demo.syntheticNote")}
      </figcaption>
    </figure>
  );
}
