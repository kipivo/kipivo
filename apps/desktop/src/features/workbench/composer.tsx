import { useHotkey } from "@tanstack/react-hotkeys";
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  CalendarClock,
  Box,
  Check,
  ChevronDown,
  CodeXml,
  FolderOpen,
  Globe2,
  ImagePlus,
  ListTree,
  LockKeyhole,
  Plug,
  Plus,
  ShieldCheck,
  Square,
  SquarePen,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Workspace } from "../../app/controller.js";
import { ComposerFiles, useMentions } from "./composer-files.js";

function ModelPicker({ app }: { app: Workspace }) {
  const { state: s, t, busy } = app;
  const [show, setShow] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!show) return;
    function away(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setShow(false);
    }
    document.addEventListener("pointerdown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
    };
  }, [show]);
  useHotkey(
    "Escape",
    () => {
      setShow(false);
      toggle.current?.focus();
    },
    { enabled: show, conflictBehavior: "allow", preventDefault: true, stopPropagation: true },
  );
  const options = s.profiles.map((p) => ({ id: p.id, label: p.name, detail: p.model }));
  if (s.codex) options.push({ id: "codex", label: "Codex CLI", detail: s.codex });
  if (s.pi) options.push({ id: "pi", label: "Pi CLI", detail: s.pi });
  if (s.external) options.push({ id: "acp", label: s.external, detail: "ACP" });
  return (
    <div
      className="picker"
      ref={root}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setShow(false);
      }}
    >
      <button
        type="button"
        className="control model"
        title={t.chooseModel}
        aria-label={t.chooseModel}
        aria-expanded={show}
        disabled={busy}
        ref={toggle}
        data-test="model"
        onClick={() => (options.length ? setShow(!show) : app.openPanel("models"))}
      >
        {app.isExternal ? <Plug /> : <Box />}
        <span>{app.modelAvailable ? s.active.label : t.addModel}</span>
        <ChevronDown size={13} />
      </button>
      {show && (
        <div className="menu" role="group" aria-label={t.chooseModel}>
          <div className="menu-scroll">
            {options.map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => {
                  setShow(false);
                  void app.chat("model", 0, item.id);
                }}
              >
                {item.id === "acp" ? <Plug /> : <Box />}
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.detail}</small>
                </span>
                {s.active.source === item.id && <Check />}
              </button>
            ))}
          </div>
          {s.messages.length > 0 && <p>{t.modelSwitch}</p>}
          <button
            type="button"
            onClick={() => {
              setShow(false);
              app.openPanel("models");
            }}
          >
            <Plus />
            {t.manage}
          </button>
        </div>
      )}
    </div>
  );
}

function Permissions({ app }: { app: Workspace }) {
  const { state: s, t } = app;
  if (app.isExternal)
    return (
      <button
        type="button"
        className="control clip"
        disabled={app.busy}
        onClick={() => app.openPanel("agent")}
      >
        <ShieldCheck />
        {t.externalGrant}
      </button>
    );
  const [show, setShow] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!show) return;
    function away(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setShow(false);
    }
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [show]);
  useHotkey(
    "Escape",
    () => {
      setShow(false);
      toggle.current?.focus();
    },
    { enabled: show, conflictBehavior: "allow", preventDefault: true, stopPropagation: true },
  );
  const blocked = app.busy || !app.modelAvailable || !s.project;
  const title = blocked ? t.protected : t.workMode;
  const mode = s.allowWrite ? "auto" : app.patch ? "review" : "ask";
  const current =
    mode === "auto"
      ? { icon: <ShieldCheck />, label: t.workModeAuto }
      : mode === "review"
        ? { icon: <SquarePen />, label: t.workModeReview }
        : { icon: <LockKeyhole />, label: t.workModeAsk };
  const options = [
    { id: "ask" as const, icon: <LockKeyhole />, label: t.workModeAsk, hint: t.workModeAskHint },
    {
      id: "review" as const,
      icon: <SquarePen />,
      label: t.workModeReview,
      hint: t.workModeReviewHint,
    },
    { id: "auto" as const, icon: <ShieldCheck />, label: t.workModeAuto, hint: t.workModeAutoHint },
  ];
  return (
    <div className="picker work-mode-picker" ref={root}>
      <button
        type="button"
        className={s.allowWrite || s.browserHost ? "control access-on" : "control"}
        data-test="permissions"
        disabled={blocked}
        title={title}
        aria-label={t.workMode}
        aria-expanded={show}
        ref={toggle}
        onClick={() => setShow(!show)}
      >
        {current.icon}
        {current.label}
        {s.browserHost && <Globe2 aria-label={s.browserHost} />}
        <ChevronDown size={13} />
      </button>
      {show && (
        <div className="menu work-mode-menu" role="menu" aria-label={t.workMode}>
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={mode === option.id}
              onClick={() => {
                setShow(false);
                void app.setWorkMode(option.id);
              }}
            >
              {option.icon}
              <span>
                <strong>{option.label}</strong>
                <small>{option.hint}</small>
              </span>
              {mode === option.id && <Check />}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setShow(false);
              app.openPanel("access");
            }}
          >
            <Globe2 />
            <span>
              <strong>{t.rights}</strong>
              <small>{t.browser}</small>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

export function Ideas({ app }: { app: Workspace }) {
  const { t, state: s, modelAvailable, busy } = app;
  if (!s.project || !modelAvailable) {
    return (
      <div className="setup-guide">
        <div className="setup-heading">
          <strong>{t.setupTitle}</strong>
          <span>{t.setupHint}</span>
        </div>
        <div className="setup-steps">
          <button
            type="button"
            className="setup-step"
            data-done={!!s.project || undefined}
            disabled={busy}
            onClick={() => void app.choose()}
          >
            {s.project ? <Check /> : <FolderOpen />}
            <span>
              <strong>{s.project || t.openProject}</strong>
              <small>{s.project ? t.setupProjectDone : t.setupProjectHint}</small>
            </span>
          </button>
          <span className="setup-arrow" aria-hidden="true">
            <ArrowRight />
          </span>
          <button
            type="button"
            className="setup-step"
            data-done={modelAvailable || undefined}
            disabled={busy}
            onClick={() => app.openPanel("models")}
          >
            {modelAvailable ? <Check /> : <Box />}
            <span>
              <strong>{modelAvailable ? s.active.label : t.connect}</strong>
              <small>{modelAvailable ? t.setupModelDone : t.setupModelHint}</small>
            </span>
          </button>
        </div>
      </div>
    );
  }
  type Idea = [typeof BookOpen, string, string];
  const primaryIdea: Idea =
    app.assistantId === "code"
      ? [CodeXml, t.explore, t.exploreText]
      : app.assistantId === "docs"
        ? [BookOpen, t.explain, t.explainText]
        : [ListTree, t.plan, t.planText];
  const allIdeas: Idea[] = [
    [BookOpen, t.explain, t.explainText],
    [CodeXml, t.explore, t.exploreText],
    [ListTree, t.plan, t.planText],
  ];
  const fallbackIdeas = allIdeas.filter((idea) => idea[1] !== primaryIdea[1]);
  return (
    <div className="ideas">
      <div className="ideas-heading">
        <strong>{t.ideasTitle}</strong>
        <span>{t.ideasHint}</span>
      </div>
      <div className="ideas-grid">
        {[primaryIdea, ...fallbackIdeas].map(([Icon, label, text]) => (
          <button
            key={label}
            type="button"
            className="idea-card"
            disabled={busy}
            onClick={() => app.compose(text)}
          >
            <Icon />
            <span>
              <strong>{label}</strong>
              <small>{text.split("\n", 1)[0]}</small>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function Composer({
  app,
  empty,
  showIdeas = true,
}: {
  app: Workspace;
  empty: boolean;
  showIdeas?: boolean;
}) {
  const { input, draft, canSend, modelAvailable, t, busy, pending, stopping, state: s } = app;
  const mentions = useMentions(app);
  useLayoutEffect(() => {
    const el = input.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + "px";
    }
  }, [draft, input, empty]);
  const over = app.remaining < 0;
  const modEnter = s.settings.sendKey === "modEnter";
  const help =
    !s.project && !modelAvailable
      ? t.start
      : !s.project
        ? t.chooseFirst
        : !modelAvailable
          ? s.active.label
            ? t.unavailable
            : t.modelFirst
          : modEnter
            ? t.readyModEnter
            : t.ready;
  const slashCommands = [
    {
      cmd: "/compact",
      label:
        app.locale === "zh-CN"
          ? "压缩较早的对话历史为结构化摘要"
          : "Compact earlier turns into a structured summary",
      run: () => {
        app.setDraft("/compact");
        setTimeout(() => void app.send(), 0);
      },
    },
    {
      cmd: "/clear",
      label: app.locale === "zh-CN" ? "开启一段全新对话" : "Start a fresh chat",
      run: () => {
        app.setDraft("");
        void app.chat("new");
      },
    },
    {
      cmd: "/skills",
      label:
        app.locale === "zh-CN"
          ? "列出可用的项目与本地 Skills"
          : "List available project and profile skills",
      run: () => {
        app.setDraft(
          app.locale === "zh-CN"
            ? "列出当前可用的所有 skill"
            : "List all available skills using the skill tool",
        );
        setTimeout(() => void app.send(), 0);
      },
    },
    {
      cmd: "/memory",
      label:
        app.locale === "zh-CN" ? "查看当前项目已保存的长期记忆" : "List saved project memories",
      run: () => {
        app.setDraft(
          app.locale === "zh-CN"
            ? "列出当前项目保存的所有记忆"
            : "List all saved memories for this project using the memory tool",
        );
        setTimeout(() => void app.send(), 0);
      },
    },
    {
      cmd: "/bots",
      label: app.locale === "zh-CN" ? "打开多 Bot 团队与群聊" : "Open Bots & Group Room",
      run: () => {
        app.setDraft("");
        app.openPanel("agent", "bots");
      },
    },
    {
      cmd: "/mcp",
      label: app.locale === "zh-CN" ? "打开 MCP 服务器管理" : "Open MCP Servers settings",
      run: () => {
        app.setDraft("");
        app.openPanel("agent", "mcp");
      },
    },
    {
      cmd: "/tasks",
      label:
        app.locale === "zh-CN"
          ? "打开定时任务与待处理队列"
          : "Open scheduled tasks & attention queue",
      run: () => {
        app.setDraft("");
        app.openOverlay("tasks");
      },
    },
  ];
  const slashQuery =
    draft.startsWith("/") && !draft.includes(" ") && !draft.includes("\n")
      ? draft.toLowerCase()
      : "";
  const slashMatches = slashQuery ? slashCommands.filter((c) => c.cmd.startsWith(slashQuery)) : [];

  function submit() {
    if (!draft.trim() || over) return;
    const exactSlash = slashCommands.find((c) => c.cmd === draft.trim().toLowerCase());
    if (exactSlash && exactSlash.cmd !== "/compact") {
      exactSlash.run();
      return;
    }
    if (pending) {
      if (!stopping) void app.steer();
      return;
    }
    if (busy) return;
    void app.send();
  }
  const imageInput = useRef<HTMLInputElement>(null);
  function readImageFiles(files: Iterable<File>) {
    const allowed = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
    for (const file of files) {
      if (!allowed.has(file.type) || file.size > 4 * 1024 * 1024) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== "string") return;
        const comma = reader.result.indexOf(",");
        const base64 = comma >= 0 ? reader.result.slice(comma + 1) : reader.result;
        if (!base64) return;
        app.addImages([{ name: file.name || "image", mediaType: file.type, data: base64 }]);
      };
      reader.readAsDataURL(file);
    }
  }
  const statusNotice = over
    ? t.files.overBudget(-app.remaining)
    : pending && stopping
      ? t.stopping
      : "";

  return (
    <div className="compose-area column">
      {app.suggestion && (
        <div className="task-suggestion" role="status">
          <CalendarClock />
          <span>
            {t.planner.suggestion} · {app.suggestion.title}
          </span>
          <button
            className="secondary"
            data-test="review-draft"
            disabled={busy || s.account.status === "offline"}
            onClick={app.inspectSuggestion}
          >
            {t.planner.reviewDraft}
          </button>
          <button className="icon small" aria-label={t.close} onClick={app.dismissSuggestion}>
            <X />
          </button>
        </div>
      )}
      {app.patch && (
        <div className="patch-status">
          {t.workMode}: {t.workModeReview}
        </div>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {mentions.popup}
        {slashMatches.length > 0 && !pending && (
          <div
            className="menu"
            role="listbox"
            aria-label="Slash commands"
            style={{ position: "static", margin: "4px 8px 0" }}
          >
            {slashMatches.map((item) => (
              <button
                key={item.cmd}
                type="button"
                role="option"
                onMouseDown={(e) => {
                  e.preventDefault();
                  item.run();
                }}
              >
                <strong>{item.cmd}</strong>
                <small style={{ marginLeft: 8 }}>{item.label}</small>
              </button>
            ))}
          </div>
        )}
        <ComposerFiles app={app} />
        {app.images.length > 0 && (
          <div
            className="attached-images"
            style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "4px 8px 0" }}
          >
            {app.images.map((img, i) => (
              <div
                key={`${img.name ?? "img"}-${i}`}
                style={{
                  position: "relative",
                  width: 48,
                  height: 48,
                  borderRadius: 6,
                  overflow: "hidden",
                  border: "1px solid var(--border)",
                }}
              >
                <img
                  src={`data:${img.mediaType};base64,${img.data}`}
                  alt={img.name || "attachment"}
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
                <button
                  type="button"
                  aria-label={t.close}
                  onClick={() => app.removeImage(i)}
                  style={{
                    position: "absolute",
                    top: 1,
                    right: 1,
                    width: 16,
                    height: 16,
                    borderRadius: 8,
                    padding: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <X size={10} />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          data-test="prompt"
          value={draft}
          ref={input}
          aria-label={t.hint}
          rows={2}
          maxLength={s.promptLimits.total * 2}
          placeholder={empty ? t.hint : t.followup}
          spellCheck={false}
          aria-controls={mentions.visible ? "mention-list" : undefined}
          aria-activedescendant={mentions.option}
          onFocus={() => mentions.focus(true)}
          onBlur={() => {
            app.drafts.rememberCaret();
            mentions.focus(false);
          }}
          onSelect={(e) =>
            app.drafts.select(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
          }
          onChange={(e) => {
            // A native dialog can restore the active element without a focus event.
            if (document.activeElement === e.currentTarget) mentions.focus(true);
            app.setDraft(e.target.value, e.target.selectionStart, e.target.selectionEnd);
          }}
          onPaste={(e) => {
            const pasted: File[] = [];
            for (const item of Array.from(e.clipboardData?.items ?? [])) {
              if (item.kind === "file" && item.type.startsWith("image/")) {
                const f = item.getAsFile();
                if (f) pasted.push(f);
              }
            }
            if (pasted.length > 0) readImageFiles(pasted);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (mentions.handle(e)) return;
            if (modEnter) {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submit();
              }
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="compose-tools">
          <ModelPicker app={app} />
          <Permissions app={app} />
          <input
            ref={imageInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) readImageFiles(Array.from(e.target.files));
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="control"
            title={
              app.locale === "zh-CN"
                ? "添加图片（支持粘贴截图）"
                : "Attach image (or paste screenshot)"
            }
            aria-label={app.locale === "zh-CN" ? "添加图片" : "Attach image"}
            disabled={busy || app.images.length >= 4}
            onClick={() => imageInput.current?.click()}
          >
            <ImagePlus size={15} />
          </button>
          {!s.project && (
            <button
              type="button"
              className="control select-folder"
              disabled={busy}
              onClick={() => void app.choose()}
            >
              <FolderOpen />
              {t.openProject}
            </button>
          )}
          <span className="space" />
          {canSend && !pending && (
            <kbd className="send-kbd" aria-hidden="true">
              {modEnter ? "⌘↵" : "↵"}
            </kbd>
          )}
          {pending ? (
            <>
              {!stopping && draft.trim() && !over && (
                <button
                  className="send"
                  type="submit"
                  data-test="steer"
                  title={`${t.send} (${modEnter ? "⌘↵" : "↵"})`}
                  aria-label={t.send}
                >
                  <ArrowUp size={19} />
                </button>
              )}
              <button
                type="button"
                className="send stop"
                aria-label={t.stop}
                title={stopping ? t.stopping : t.stop}
                disabled={stopping}
                data-test="stop"
                onClick={() => void app.stop()}
              >
                <Square size={13} fill="currentColor" />
              </button>
            </>
          ) : (
            <button
              className="send"
              type="submit"
              data-test="send"
              title={canSend ? `${t.send} (${modEnter ? "⌘↵" : "↵"})` : help}
              aria-label={t.send}
              disabled={busy || !draft.trim() || over}
            >
              <ArrowUp size={19} />
            </button>
          )}
        </div>
      </form>
      {empty && showIdeas && <Ideas app={app} />}
      {statusNotice ? (
        <div className={over ? "hint warning" : "hint"}>{statusNotice}</div>
      ) : (
        !empty && <div className="compose-spacer" />
      )}
    </div>
  );
}
