import {
  ArrowDown,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Copy,
  FilePenLine,
  FileText,
  FolderOpen,
  Globe2,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Wrench,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Workspace } from "../../app/controller.js";
import type { Event, Exchange } from "../../bindings.gen.js";
import type { Labels } from "../../i18n/index.js";
import mark from "../../kipivo.svg";
import { Proposals } from "./changes.js";

function CopyText({ value, t, label = t.copy }: { value: string; t: Labels; label?: string }) {
  const [outcome, setOutcome] = useState<"copy" | "copied" | "copyError">("copy");
  useEffect(() => {
    if (outcome === "copy") return;
    const timer = setTimeout(() => setOutcome("copy"), 1500);
    return () => clearTimeout(timer);
  }, [outcome]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setOutcome("copied");
    } catch {
      const el = document.createElement("textarea");
      el.style.cssText = "position:fixed;left:-100vw";
      document.body.append(el);
      el.value = value;
      el.select();
      try {
        setOutcome(document.execCommand("copy") ? "copied" : "copyError");
      } catch {
        setOutcome("copyError");
      }
      el.remove();
    }
  }
  const Icon = outcome === "copy" ? Copy : outcome === "copied" ? Check : CircleAlert;
  return (
    <button
      className="icon small"
      aria-label={outcome === "copy" ? label : t[outcome]}
      title={outcome === "copy" ? label : t[outcome]}
      onClick={() => void copy()}
    >
      <Icon />
    </button>
  );
}

const COLLAPSE_CODE_LINES = 18;

function CodeBlock({ code, lang, t }: { code: string; lang: string; t: Labels }) {
  const trimmed = code.endsWith("\n") ? code.slice(0, -1) : code;
  const lineCount = trimmed ? trimmed.split("\n").length : 0;
  const collapsible = lineCount > COLLAPSE_CODE_LINES;
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <span className="code-head">
        <span className="code-meta">
          <span className="code-lang">{lang || "text"}</span>
          {lineCount > 0 && <span className="code-lines">{t.codeLines(lineCount)}</span>}
        </span>
        <span className="code-actions">
          {collapsible && (
            <button
              type="button"
              className="code-toggle"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
            >
              {expanded ? <ChevronUp /> : <ChevronDown />}
              <span>{expanded ? t.collapseCode : t.expandCode}</span>
            </button>
          )}
          <CopyText t={t} value={code} />
        </span>
      </span>
      <code className={collapsible && !expanded ? "code-collapsed" : undefined}>{code}</code>
    </>
  );
}

// Model-provided links are untrusted. Display the parsed host and offer
// a copy action without creating a navigation target in the WebView.
function webSource(href?: string) {
  if (!href || href.length > 2048 || !/^https?:\/\//i.test(href)) return;
  try {
    const url = new URL(href);
    if (!url.username && !url.password && url.hostname) return url;
  } catch {
    return;
  }
}

export const Answer = memo(function Answer({
  text,
  t,
  showSources = false,
}: {
  text: string;
  t: Labels;
  showSources?: boolean;
}) {
  if (text.length > 100000) return <div className="plain">{text}</div>;
  return (
    <div className="markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children, href }) => {
            const url = showSources && webSource(href);
            if (!url) return <span>{children}</span>;
            return (
              <span>
                {children}
                <span className="web-source" title={url.href}>
                  <bdi dir="ltr">{url.host}</bdi>
                  <CopyText t={t} value={url.href} label={t.copyLink + " · " + url.host} />
                </span>
              </span>
            );
          },
          img: ({ alt }) => <span>{alt}</span>,
          input: ({ checked }) => <input readOnly disabled checked={!!checked} type="checkbox" />,
          pre: ({ children }) => (
            <div className="code">
              <pre>{children}</pre>
            </div>
          ),
          code: ({ children, className }) =>
            typeof children === "string" && children.includes("\n") ? (
              <CodeBlock code={children} lang={className?.replace("language-", "") ?? ""} t={t} />
            ) : (
              <code>{children}</code>
            ),
          table: ({ children }) => (
            <div className="table">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});

function label(t: Labels, step: Event) {
  switch (step.kind) {
    case "list":
      return [FolderOpen, t.list] as const;
    case "search":
      return [Search, t.search] as const;
    case "lookup_command":
      return [Search, t.lookupCommand] as const;
    case "read":
      return [FileText, t.read] as const;
    case "edit":
      return [FilePenLine, t.edit] as const;
    case "web_search":
      return [Globe2, t.searchWeb] as const;
    case "browser":
      return [Globe2, t.browser] as const;
    default:
      return [Wrench, t.tool] as const;
  }
}
function Change({ event }: { event: Event }) {
  return (
    <div className="change">
      <FilePenLine />
      <code>{event.text}</code>
      {event.counted && (
        <span>
          <b>+{event.added ?? 0}</b> <i>−{event.removed ?? 0}</i>
        </span>
      )}
    </div>
  );
}

function summarizeSteps(calls: Event[], t: Labels) {
  const counts = new Map<string, number>();
  for (const step of calls) {
    const [, name] = label(t, step);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .slice(0, 3)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(" · ");
}

function Activity({
  steps,
  t,
  live,
  defaultOpen,
}: {
  steps: Event[];
  t: Labels;
  live: boolean;
  defaultOpen: boolean;
}) {
  const calls = steps.filter((e) => e.type === "step");
  const current = calls.at(-1);
  const changes = steps.filter((e) => e.type === "change");
  const hasFailure = calls.some((v) => v.status === "failed");
  const isRunning = live && current?.status === "running";
  const summaryText = isRunning
    ? label(t, current)[1]
    : calls.length > 0
      ? summarizeSteps(calls, t)
      : t.tools;
  return (
    <div className="activity">
      {current && (
        <details open={defaultOpen || undefined}>
          <summary>
            <ChevronRight />
            {isRunning ? (
              <LoaderCircle className="spin activity-state running" />
            ) : hasFailure ? (
              <CircleAlert className="activity-state warning" />
            ) : (
              <Check className="activity-state ok" />
            )}
            <span className="activity-summary-tags">{summaryText}</span>
            <span className="activity-count">{calls.length}</span>
          </summary>
          <div className="activity-steps">
            {calls.map((step) => {
              const [Icon, name] = label(t, step);
              const [Status, title] =
                step.status === "failed"
                  ? [CircleAlert, t.failed]
                  : step.status === "succeeded"
                    ? [Check, t.succeeded]
                    : live
                      ? [LoaderCircle, t.running]
                      : [Ban, t.interrupted];
              return (
                <div className="step" key={step.sequence}>
                  <Icon />
                  <span className="step-name">{name}</span>
                  <span className={step.status} title={title} aria-label={title}>
                    <Status />
                  </span>
                </div>
              );
            })}
          </div>
        </details>
      )}
      {changes.map((event, i) => (
        <Change event={event} key={i} />
      ))}
    </div>
  );
}

function Pair({ entry, app, index }: { entry: Exchange; app: Workspace; index?: number }) {
  const live = index === undefined;
  const { t, state: s } = app;
  const denied = entry.error === "STOPPED";
  return (
    <article className="pair">
      <div className="question">
        <div className="user-actions">
          <CopyText value={entry.question} t={t} />
          <button
            className="icon small"
            title={t.reuse}
            aria-label={t.reuse}
            disabled={app.busy}
            onClick={() => app.compose(entry.question)}
          >
            <Pencil />
          </button>
        </div>
        <div className="bubble">{entry.question}</div>
      </div>
      <div className="answer">
        <div className="byline">
          <img src={mark} alt="" />
          <strong>{s.active.source === "acp" ? s.active.label : "Kipivo"}</strong>
          {s.active.source !== "acp" && <span>{s.active.label}</span>}
          {live && <LoaderCircle className="spin" />}
        </div>
        <Activity steps={entry.steps} t={t} live={live} defaultOpen={s.settings.expandTools} />
        {!entry.answer && live && (
          <p className="working" role="status">
            {app.pending?.compacting ? t.compacting : t.working}
          </p>
        )}
        {entry.answer &&
          (live ? (
            <div className="plain streaming">{entry.answer}</div>
          ) : (
            <Answer
              text={entry.answer}
              t={t}
              showSources={entry.steps.some(
                (step) => step.kind === "web_search" && step.status === "succeeded",
              )}
            />
          ))}
        {!live && <Proposals app={app} entry={entry} />}
        {entry.error && (
          <div className={denied ? "stopped" : "error"} role="status">
            {denied ? <Ban /> : <CircleAlert />}
            {t.errors[entry.error as keyof typeof t.errors] ?? t.errors.UNKNOWN}
          </div>
        )}
        {!live && (
          <div className="answer-actions">
            {entry.answer && <CopyText value={entry.answer} t={t} />}
            {app.canSend && (
              <button
                className="icon small"
                title={t.retry}
                aria-label={t.retry}
                disabled={app.busy}
                onClick={() => void app.retry(index)}
              >
                <RefreshCw />
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
export function Transcript({ app }: { app: Workspace }) {
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const { state: s, pending, t } = app;
  useLayoutEffect(() => {
    follow.current = true;
    setShowJumpBottom(false);
  }, [s.active.id, s.messages.length, !!pending]);
  useLayoutEffect(() => {
    const node = list.current;
    if (follow.current && node) node.scrollTop = node.scrollHeight;
  }, [pending, s]);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    // Resizing the window or composer can reflow a finished reply without a new message.
    const observer = new ResizeObserver(() => {
      if (follow.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const target = app.messageTarget;
    if (target?.chat !== s.active.id) return;
    const match = list.current?.querySelectorAll<HTMLElement>(".column > article")[target.message];
    if (!match) return;
    follow.current = false;
    setShowJumpBottom(true);
    match.scrollIntoView({ block: "center" });
    match.classList.add("search-focus");
    const timeout = setTimeout(() => match.classList.remove("search-focus"), 2600);
    return () => {
      clearTimeout(timeout);
      match.classList.remove("search-focus");
    };
  }, [app.messageTarget, s.active.id]);
  function jumpToBottom() {
    const node = list.current;
    if (!node) return;
    follow.current = true;
    setShowJumpBottom(false);
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }
  return (
    <div className="messages-shell">
      <div
        ref={list}
        className="messages"
        onScroll={(e) => {
          const n = e.currentTarget;
          const distance = n.scrollHeight - n.scrollTop - n.clientHeight;
          const nearBottom = distance < 96;
          follow.current = nearBottom;
          const shouldShow = distance > 140;
          setShowJumpBottom((prev) => (prev === shouldShow ? prev : shouldShow));
        }}
      >
        <div className="column">
          {s.messages.map((entry, i) => (
            <Pair app={app} entry={entry} index={i} key={s.active.id + "." + i} />
          ))}
          {pending && <Pair app={app} entry={pending} />}
        </div>
      </div>
      {showJumpBottom && (
        <button
          type="button"
          className="jump-bottom"
          onClick={jumpToBottom}
          aria-label={t.jumpToBottom}
        >
          {pending && <span className="jump-dot" aria-hidden="true" />}
          <ArrowDown />
          <span>{pending ? t.streamingReply : t.jumpToBottom}</span>
        </button>
      )}
    </div>
  );
}
