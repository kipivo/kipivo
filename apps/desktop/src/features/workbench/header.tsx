import { useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import {
  Bell,
  CalendarClock,
  ChevronDown,
  FolderOpen,
  Files,
  GitBranch,
  GitCompareArrows,
  Globe2,
  PanelLeft,
  PanelRight,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  SquarePen,
} from "lucide-react";
import type { ReactNode } from "react";
import type { Workspace } from "../../app/controller.js";

function formatShortTokens(n: number) {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K`;
  return String(n);
}

export function Header({ app, terminal }: { app: Workspace; terminal: ReactNode }) {
  const { state: s, t, busy, projectPanel } = app;
  const hotkeys = useAppHotkeys();
  const formatKey = useFormatForDisplay();
  const paletteShortcut = formatKey(hotkeys["palette.open"].defaultHotkey);
  const {
    git,
    index: { unread: count },
  } = projectPanel;
  const usage = s.usage;
  const used = usage.used ?? 0;
  const pct = usage.window ? Math.min(100, Math.round((used / usage.window) * 100)) : 0;
  const ringCirc = 2 * Math.PI * 5.5;
  const ringOffset = ringCirc * (1 - pct / 100);
  const gaugeTone = pct >= 90 ? "critical" : pct >= 75 ? "warn" : "normal";

  const branch = git?.detached ? t.detachedHead : git?.branch;
  const branchDetails = [
    branch,
    git?.head ? git.head.slice(0, 7) : "",
    git?.ahead ? `↑${git.ahead}` : "",
    git?.behind ? `↓${git.behind}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <header className="drag">
      {!app.showSide && (
        <button
          className="icon"
          aria-label={t.showSidebar}
          title={t.showSidebar}
          onClick={() => app.setSide(true)}
        >
          <PanelLeft />
        </button>
      )}
      <button
        type="button"
        className="project"
        data-test="project"
        aria-label={s.project ? t.switchProject : t.openProject}
        title={s.project || t.openProject}
        onClick={() => void app.choose()}
        disabled={busy}
      >
        <FolderOpen />
        <span>{s.project || t.openProject}</span>
        <ChevronDown size={13} />
      </button>
      {s.active.title && (
        <>
          <span className="slash">/</span>
          <span className="header-title">{s.active.title}</span>
        </>
      )}
      <div className="space" />
      <button
        type="button"
        className="control palette-trigger"
        data-test="command-palette"
        title={`${t.commandPalette} (${paletteShortcut})`}
        aria-label={t.commandPalette}
        onClick={app.openPalette}
      >
        <Search />
        <kbd>{paletteShortcut}</kbd>
      </button>
      {branch && (
        <button
          type="button"
          className="control branch"
          title={branchDetails}
          aria-label={branchDetails}
          disabled={busy}
          onClick={() => app.openOverlay("changes")}
        >
          <GitBranch />
          <span>{branch}</span>
        </button>
      )}
      {s.browserHost && (
        <button
          className="control host"
          title={s.browserHost}
          disabled={busy}
          onClick={() => app.openPanel("access")}
        >
          <Globe2 />
          <span>{s.browserHost}</span>
        </button>
      )}
      {!!usage.window && (
        <span
          className="usage context-gauge"
          data-tone={gaugeTone}
          title={[
            `${t.context}: ${usage.estimated ? "≈ " : ""}${used.toLocaleString()} / ${usage.window.toLocaleString()} (${pct}%)`,
            usage.cacheRead ? `${t.cachedTokens}: ${usage.cacheRead.toLocaleString()}` : "",
            usage.masked ? `${t.maskedSecrets}: ${usage.masked}` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--edge)" strokeWidth="1.8" />
            <circle
              cx="7"
              cy="7"
              r="5.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeDasharray={ringCirc}
              strokeDashoffset={ringOffset}
              transform="rotate(-90 7 7)"
            />
          </svg>
          <span>{formatShortTokens(used)}</span>
        </span>
      )}
      {!!usage.masked && (
        <span
          className="privacy-badge"
          title={`${t.privacyProtected}: ${usage.masked}`}
          aria-label={`${t.privacyProtected}: ${usage.masked}`}
        >
          <ShieldCheck />
          <span>{usage.masked}</span>
        </span>
      )}
      <button
        className="icon task-bell"
        data-test="notifications"
        disabled={busy || s.account.status === "offline"}
        aria-label={t.planner.notifications + (count ? " · " + count : "")}
        title={t.planner.notifications}
        onClick={() => app.openOverlay("notifications")}
      >
        <Bell />
        {count > 0 && <small>{count > 99 ? "99+" : count}</small>}
      </button>
      <button
        className="icon"
        data-test="tasks"
        disabled={busy || s.account.status === "offline"}
        aria-label={t.activity}
        title={t.activity}
        onClick={() => app.openOverlay("tasks")}
      >
        <CalendarClock />
      </button>
      {terminal}
      {s.project && (
        <button
          type="button"
          className="icon open-files"
          data-test="files"
          title={t.files.title}
          aria-label={t.files.title}
          aria-pressed={app.showInspector && projectPanel.tab === "files"}
          onClick={() =>
            app.showInspector && projectPanel.tab === "files"
              ? app.toggleInspector()
              : projectPanel.files()
          }
        >
          <Files />
        </button>
      )}
      {s.project && (
        <button
          className="icon"
          data-test="changes"
          disabled={busy}
          title={t.changes}
          aria-label={t.changes}
          onClick={() => app.openOverlay("changes")}
        >
          <GitCompareArrows />
        </button>
      )}
      <button
        className="icon inspector-toggle"
        data-test="inspector"
        aria-label={t.inspectorTitle}
        title={t.inspectorTitle}
        aria-pressed={app.showInspector}
        onClick={app.toggleInspector}
        disabled={busy}
      >
        <PanelRight />
      </button>
      {!app.showSide && (
        <button
          className="icon"
          title={t.newChat}
          aria-label={t.newChat}
          disabled={busy}
          onClick={() => void app.chat("new")}
        >
          <SquarePen />
        </button>
      )}
      <button
        className="icon"
        title={t.settings}
        aria-label={t.settings}
        disabled={busy}
        onClick={() => app.openPanel("models")}
      >
        <SlidersHorizontal />
      </button>
    </header>
  );
}
