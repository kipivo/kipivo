import { useTranslations } from "@kipivo/i18n/desktop";
import { lazy, Suspense, useCallback, useMemo, useState, type ReactNode } from "react";
import { isDesktop, isDesktopWeb } from "../../lib/runtime.js";
import { ChatComposer } from "./chat-composer.js";
import { ChatHeader } from "./chat-header.js";
import { MessageList } from "./message-list.js";
import { useChat } from "./use-chat.js";
import { useWorkspacePanels } from "./workspace-panels.js";

const ProviderSettings = lazy(() => import("./provider-settings.js"));

const hints = {
  readOnly: "disclaimer",
  workspaceWrite: "permissions.workspaceHint",
  fullAccess: "permissions.fullHint",
} as const;

type ChatProps = {
  account: ReactNode;
  owner: string | null;
  switched: boolean;
  terminal: { visible: boolean; maximized: boolean; toggle: ReactNode; panel: ReactNode } | null;
};

export function Chat({ account, terminal, owner, switched }: ChatProps) {
  const t = useTranslations("app");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const chat = useChat(owner, switched);
  const panels = useWorkspacePanels(chat, () => setSettingsOpen(true));
  const { current, live } = chat.work.desk;
  const runs = useMemo(() => {
    const map = new Map(current.runs.map((r) => [r.at, r]));
    if (live) map.set(live.at, live);
    return map;
  }, [current.runs, live]);
  const roles = useMemo(
    () => new Map(current.tasks.map((task) => [task.id, task.role])),
    [current.tasks],
  );
  const {
    canChat,
    applyProfiles,
    compact,
    selection,
    kind,
    access,
    blocked,
    reset,
    transcript: { messages, phase, error, usage },
    history,
    follow,
    composer: { draft, write, editor },
  } = chat;
  const { add } = editor;
  const quoteLabel = t("timeline.selected");
  const quote = useCallback(
    (text: string) => {
      add({ kind: "quote", name: quoteLabel, text: text.slice(0, 4000) });
    },
    [add, quoteLabel],
  );
  const busy = phase !== "idle";
  const empty = messages.length === 0;
  const docked = terminal?.visible;
  const maximized = docked && terminal.maximized;
  const hint = !canChat
    ? "previewHint"
    : isDesktopWeb
      ? "demoHint"
      : kind === "acp"
        ? "acpDisclaimer"
        : kind === "kipivo" && access !== "readOnly"
          ? access === "fullAccess"
            ? "permissions.builtinBrowserHint"
            : "permissions.builtinHint"
          : hints[access];
  const newChatDisabled =
    busy ||
    blocked ||
    (empty &&
      !draft &&
      !editor.draft.parts.length &&
      !editor.draft.review &&
      !current.tasks.length &&
      !chat.detached &&
      !error &&
      access === "readOnly");

  return (
    <div className="flex h-dvh min-w-0 overflow-hidden text-sm leading-[1.55]">
      {panels.sidebar}
      <div
        className="studio-center relative flex min-w-0 flex-1 flex-col"
        onDragOver={(e) => {
          if (isDesktop && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = chat.detached ? "none" : "copy";
            if (!chat.detached) setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (!isDesktop || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(false);
          if (!chat.detached) void editor.attach(Array.from(e.dataTransfer.files));
        }}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-accent bg-canvas/95 font-medium text-accent">
            {t("attachments.drop")}
          </div>
        )}
        <ChatHeader
          toggle={panels.toggle}
          tools={panels.tools}
          trailing={panels.trailing}
          terminalToggle={terminal?.toggle}
          account={account}
          projectLabel={chat.work.project?.label}
          kind={kind}
          model={selection.model}
          usage={usage}
          busy={busy}
          blocked={blocked}
          newChatDisabled={newChatDisabled}
          onNewChat={() => void reset("new")}
          onCompact={compact}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        {settingsOpen && (
          <Suspense fallback={null}>
            <ProviderSettings
              selected={selection.model.connectionId}
              apply={applyProfiles}
              close={() => setSettingsOpen(false)}
            />
          </Suspense>
        )}
        <main
          hidden={maximized}
          className={`flex min-h-0 flex-1 flex-col items-center ${empty ? "justify-center-safe overflow-y-auto [@media(height<=440px)]:justify-start" : ""}`}
        >
          <MessageList
            messages={messages}
            phase={phase}
            error={error}
            kind={kind}
            runs={runs}
            roles={roles}
            reviews={chat.reviews}
            busy={busy}
            blocked={blocked}
            detached={chat.detached}
            docked={docked}
            history={history}
            follow={follow}
            quote={quote}
            onReview={panels.review}
            onEditPrompt={write}
          />
          {panels.status}
          <ChatComposer
            chat={chat}
            empty={empty}
            docked={docked}
            onManageProviders={() => setSettingsOpen(true)}
          />
        </main>
        <footer
          hidden={maximized}
          className="px-5 pt-3.25 pb-4 text-center text-xs/4.5 text-secondary short:py-2"
        >
          {t(hint)}
        </footer>
        {terminal?.panel}
      </div>
      {panels.inspector}
      {panels.dialogs}
    </div>
  );
}
