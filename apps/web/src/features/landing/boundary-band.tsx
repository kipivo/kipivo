import { useTranslations } from "@kipivo/i18n/web";
import { useEffect, useRef, useState, type MouseEvent } from "react";

type NodeId = "ui" | "runtime" | "model" | "perms" | "pty" | "grant";

const allNodes: readonly NodeId[] = ["ui", "runtime", "model", "perms", "pty", "grant"];
const minimalNodes: readonly NodeId[] = ["ui", "grant"];

const leftNodes = [
  {
    id: "ui",
    titleKey: "landing.boundary.stageUiTitle",
    metaKey: "landing.boundary.stageUiMeta",
    port: "ipc",
    icon: "M4 5h16v11H4zM8 19h8",
    color: "#f59e0b",
  },
  {
    id: "runtime",
    titleKey: "landing.boundary.stageRuntimeTitle",
    metaKey: "landing.boundary.stageRuntimeMeta",
    port: "stdio",
    icon: "M4 6h16v12H4zM8 10l2.5 2L8 14m4.5 0H16",
    color: "#38bdf8",
  },
  {
    id: "model",
    titleKey: "landing.boundary.stageModelTitle",
    metaKey: "landing.boundary.stageModelMeta",
    port: "tls",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18",
    color: "#38bdf8",
  },
] as const;

const rightNodes = [
  {
    id: "perms",
    titleKey: "landing.boundary.statPermsValue",
    metaKey: "landing.boundary.statPermsLabel",
    port: "fs",
    icon: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z",
    color: "#10b981",
  },
  {
    id: "pty",
    titleKey: "landing.boundary.statPtyValue",
    metaKey: "landing.boundary.statPtyLabel",
    port: "pty",
    icon: "M5 7h14v10H5zM9 11l2 1.5L9 14",
    color: "#10b981",
  },
  {
    id: "grant",
    titleKey: "landing.boundary.statGrantValue",
    metaKey: "landing.boundary.statGrantLabel",
    port: "gate",
    icon: "M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6l-7-3Z",
    color: "#f59e0b",
  },
] as const;

const leftPaths: Record<"ui" | "runtime" | "model", string> = {
  ui: "M 278 78 C 330 78, 326 164, 366 164",
  runtime: "M 278 210 C 322 210, 326 210, 366 210",
  model: "M 278 342 C 330 342, 326 256, 366 256",
};

const rightPaths: Record<"perms" | "pty" | "grant", string> = {
  perms: "M 634 164 C 674 164, 670 78, 722 78",
  pty: "M 634 210 C 674 210, 678 210, 722 210",
  grant: "M 634 256 C 674 256, 670 342, 722 342",
};

function updateSpotlight(event: MouseEvent<HTMLElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty("--mx", `${event.clientX - rect.left}px`);
  event.currentTarget.style.setProperty("--my", `${event.clientY - rect.top}px`);
}

function GripDots() {
  return (
    <svg
      width="10"
      height="14"
      viewBox="0 0 10 14"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0 text-secondary/45"
    >
      <circle cx="2.5" cy="2.5" r="1" />
      <circle cx="7.5" cy="2.5" r="1" />
      <circle cx="2.5" cy="7" r="1" />
      <circle cx="7.5" cy="7" r="1" />
      <circle cx="2.5" cy="11.5" r="1" />
      <circle cx="7.5" cy="11.5" r="1" />
    </svg>
  );
}

export function BoundaryBand() {
  const t = useTranslations("common");
  const [connected, setConnected] = useState<Set<NodeId>>(() => new Set(allNodes));
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current) window.clearTimeout(timer);
    };
  }, []);

  function clearSequence() {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }

  function toggleNode(id: NodeId) {
    clearSequence();
    setConnected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function resetNodes() {
    clearSequence();
    setConnected(new Set(minimalNodes));
  }

  function connectAll() {
    clearSequence();
    const missing = allNodes.filter((id) => !connected.has(id));
    if (missing.length === 0) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setConnected(new Set(allNodes));
      return;
    }
    // Fire each disconnected boundary sequentially for a living circuit-board feel.
    missing.forEach((id, index) => {
      const timer = window.setTimeout(() => {
        setConnected((prev) => new Set(prev).add(id));
      }, index * 95);
      timersRef.current.push(timer);
    });
  }

  return (
    <section
      id="architecture"
      className="border-y border-line bg-canvas scroll-mt-20 py-20 sm:py-28"
    >
      <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div className="max-w-2xl">
            <h2 className="text-3xl font-semibold tracking-[-0.035em] text-balance sm:text-[2.65rem] sm:leading-[1.1]">
              {t("landing.boundary.heading")}
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-secondary text-pretty sm:text-base">
              {t("landing.boundary.lead")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={resetNodes} className="btn-ghost-sm">
              {t("landing.boundary.graphReset")}
            </button>
            <button type="button" onClick={connectAll} className="btn-pill-sm">
              {t("landing.boundary.graphConnectAll")}
            </button>
          </div>
        </div>

        {/* Interactive Circuit Node-Graph Canvas */}
        <div className="web-graph-grid relative mt-10 overflow-hidden rounded-[26px] border border-line bg-surface/65 p-5 sm:p-8 lg:p-10">
          {/* Multi-layer glowing SVG signal paths */}
          <svg
            viewBox="0 0 1000 420"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 hidden size-full lg:block"
          >
            <defs>
              <filter id="kipivo-wire-glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="3.2" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {leftNodes.map((node) => {
              const active = connected.has(node.id);
              const d = leftPaths[node.id];
              return (
                <g key={node.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={active ? node.color : "currentColor"}
                    strokeOpacity={active ? 0.25 : 0.9}
                    strokeWidth={active ? "4" : "1.2"}
                    className={active ? "" : "text-line"}
                    filter={active ? "url(#kipivo-wire-glow)" : undefined}
                  />
                  {active && (
                    <>
                      <path
                        d={d}
                        fill="none"
                        stroke={node.color}
                        strokeOpacity="0.6"
                        strokeWidth="1.5"
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={node.color}
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        className="web-signal-flow"
                        filter="url(#kipivo-wire-glow)"
                      />
                    </>
                  )}
                </g>
              );
            })}

            {rightNodes.map((node) => {
              const active = connected.has(node.id);
              const d = rightPaths[node.id];
              return (
                <g key={node.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={active ? node.color : "currentColor"}
                    strokeOpacity={active ? 0.25 : 0.9}
                    strokeWidth={active ? "4" : "1.2"}
                    className={active ? "" : "text-line"}
                    filter={active ? "url(#kipivo-wire-glow)" : undefined}
                  />
                  {active && (
                    <>
                      <path
                        d={d}
                        fill="none"
                        stroke={node.color}
                        strokeOpacity="0.6"
                        strokeWidth="1.5"
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={node.color}
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        className="web-signal-flow"
                        filter="url(#kipivo-wire-glow)"
                      />
                    </>
                  )}
                </g>
              );
            })}
          </svg>

          <div className="relative grid items-center gap-4 lg:min-h-[350px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-12">
            {/* Left nodes: Runtimes & Interfaces */}
            <div className="grid gap-3.5">
              {leftNodes.map((node) => {
                const active = connected.has(node.id);
                const warm = node.color === "#f59e0b";
                return (
                  <button
                    key={node.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleNode(node.id)}
                    onMouseMove={updateSpotlight}
                    className={`spotlight-card group relative flex cursor-pointer flex-col gap-2 rounded-2xl border p-4 text-left transition-[border-color,background-color,box-shadow,transform,opacity] duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                      active
                        ? warm
                          ? "border-amber-500/45 bg-surface shadow-[0_10px_28px_-16px_rgba(245,158,11,0.4)]"
                          : "border-accent/45 bg-surface shadow-[0_10px_28px_-16px_rgba(2,132,199,0.38)]"
                        : "border-line bg-surface/70 opacity-70 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-ink">
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className={
                            active ? (warm ? "text-amber-500" : "text-accent") : "text-secondary"
                          }
                        >
                          <path d={node.icon} />
                        </svg>
                        <span>{t(node.titleKey)}</span>
                      </span>
                      <GripDots />
                    </div>
                    <span className="text-xs leading-relaxed text-secondary">
                      {t(node.metaKey)}
                    </span>
                    <div className="mt-0.5 flex items-center justify-end gap-1.5 font-mono text-[10px] text-secondary">
                      <span>{node.port}</span>
                      <span
                        className={`size-2 rounded-full transition-all duration-200 ${
                          active
                            ? warm
                              ? "bg-amber-400 shadow-[0_0_0_4px_rgba(245,158,11,0.22)]"
                              : "bg-sky-400 shadow-[0_0_0_4px_rgba(56,189,248,0.22)]"
                            : "bg-line"
                        }`}
                        aria-hidden="true"
                      />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Center gatekeeper: Rust Native Host */}
            <div className="specular-frame rounded-2xl border border-ink/15 bg-canvas p-5 shadow-[0_20px_54px_-22px_rgba(15,17,21,0.32)] dark:border-white/15 dark:bg-[#0c0e13] dark:shadow-[0_26px_70px_-20px_rgba(0,0,0,0.92)]">
              <div className="flex items-center justify-between gap-2 border-b border-line pb-3.5">
                <div>
                  <h3 className="text-base font-semibold tracking-tight text-ink">
                    {t("landing.boundary.stageHostTitle")}
                  </h3>
                  <p className="mt-0.5 font-mono text-[11px] text-secondary">
                    {t("landing.boundary.stageHostMeta")}
                  </p>
                </div>
                <span className="inline-flex size-2.5 shrink-0 animate-pulse rounded-full bg-emerald-500 shadow-[0_0_0_4px_rgba(16,185,129,0.2)]" />
              </div>

              <ul className="mt-3.5 grid gap-2 text-xs">
                {[...leftNodes, ...rightNodes].map((item) => {
                  const active = connected.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 transition-colors duration-200 ${
                        active
                          ? "border-line bg-surface/85 text-ink"
                          : "border-line/50 bg-surface/35 text-secondary"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="size-1.5 rounded-full transition-colors"
                          style={{ backgroundColor: active ? item.color : "var(--color-line)" }}
                          aria-hidden="true"
                        />
                        <span className={active ? "font-medium" : ""}>{t(item.titleKey)}</span>
                      </span>
                      <span
                        className={`font-mono text-[11px] transition-colors ${
                          active ? "text-emerald-600 dark:text-emerald-400" : "text-secondary/45"
                        }`}
                      >
                        {active ? "✓" : "·"}
                      </span>
                    </li>
                  );
                })}
              </ul>

              <p className="mt-3.5 font-mono text-[11px] tabular-nums text-secondary">
                {t("landing.boundary.graphActiveCount", {
                  active: connected.size,
                  total: allNodes.length,
                })}
              </p>
            </div>

            {/* Right nodes: Enforced Guarantees */}
            <div className="grid gap-3.5">
              {rightNodes.map((node) => {
                const active = connected.has(node.id);
                const warm = node.color === "#f59e0b";
                return (
                  <button
                    key={node.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleNode(node.id)}
                    onMouseMove={updateSpotlight}
                    className={`spotlight-card group relative flex cursor-pointer flex-col gap-2 rounded-2xl border p-4 text-left transition-[border-color,background-color,box-shadow,transform,opacity] duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                      active
                        ? warm
                          ? "border-amber-500/45 bg-surface shadow-[0_10px_28px_-16px_rgba(245,158,11,0.36)]"
                          : "border-emerald-500/45 bg-surface shadow-[0_10px_28px_-16px_rgba(16,185,129,0.34)]"
                        : "border-line bg-surface/70 opacity-70 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 font-mono text-sm font-semibold tracking-tight tabular-nums text-ink">
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className={
                            active
                              ? warm
                                ? "text-amber-500"
                                : "text-emerald-500"
                              : "text-secondary"
                          }
                        >
                          <path d={node.icon} />
                        </svg>
                        <span>{t(node.titleKey)}</span>
                      </span>
                      <GripDots />
                    </div>
                    <span className="text-xs leading-relaxed text-secondary">
                      {t(node.metaKey)}
                    </span>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-secondary">
                      <span
                        className={`size-2 rounded-full transition-all duration-200 ${
                          active
                            ? warm
                              ? "bg-amber-400 shadow-[0_0_0_4px_rgba(245,158,11,0.22)]"
                              : "bg-emerald-400 shadow-[0_0_0_4px_rgba(16,185,129,0.22)]"
                            : "bg-line"
                        }`}
                        aria-hidden="true"
                      />
                      <span>{node.port}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="relative mt-6 text-center text-xs text-secondary">
            {t("landing.boundary.graphHint")}
          </p>
        </div>
      </div>
    </section>
  );
}
