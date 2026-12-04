import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { Button, Textarea } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { MemorySuggestions } from "./memory-suggestions";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "@kipivo/blocks";
import {
  RemoveSetting,
  SettingsError,
  SettingsField,
  SettingsListStatus,
  SettingsSection,
  SettingsTime,
  type Bot,
} from "@kipivo/blocks/chat-support";

const scopes = ["bot", "workspace"] as const;
type Scope = (typeof scopes)[number];
const scopeCopy = {
  bot: { label: m.memoryScopeBot, hint: m.memoryScopeBotHint },
  workspace: { label: m.memoryScopeWorkspace, hint: m.memoryScopeWorkspaceHint },
};

export function BotMemorySettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const cache = useQueryClient();
  const memory = useQuery(client.queries.memories(bot.workspaceId, bot.id));
  const [editing, setEditing] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const id = useId();

  function refresh() {
    void cache.invalidateQueries({ queryKey: keys.memories(bot.workspaceId).slice(0, -1) });
  }

  function closeEditor() {
    setEditing(false);
    addButton.current?.focus();
  }

  return (
    <SettingsSection
      title={t(m.botSettingsMemory)}
      description={t(m.memoryContextHint)}
      actions={
        <Button
          ref={addButton}
          size="sm"
          variant="primary"
          aria-expanded={editing}
          onClick={() => setEditing((open) => !open)}
        >
          {t(m.memoryAdd)}
        </Button>
      }
    >
      {editing && (
        <MemoryEditor
          bot={bot}
          onCancel={closeEditor}
          onSaved={() => {
            closeEditor();
            refresh();
          }}
        />
      )}
      <MemorySuggestions workspaceId={bot.workspaceId} />
      <SettingsListStatus
        pending={memory.isPending}
        error={memory.error}
        retry={() => void memory.refetch()}
      />
      {memory.data &&
        scopes.map((scope) => {
          const entries = memory.data.filter((entry) => entry.scope === scope);
          return (
            <section
              key={scope}
              className="grid gap-2 border-t border-border pt-3"
              aria-labelledby={`${id}-${scope}`}
            >
              <div>
                <h3 id={`${id}-${scope}`} className="text-sm font-semibold">
                  {t(scopeCopy[scope].label)}
                </h3>
                <p className="mt-1 text-sm text-muted-foreground">{t(scopeCopy[scope].hint)}</p>
              </div>
              {entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t(m.memoryEmpty)}</p>
              ) : (
                <ul role="list" className="divide-y divide-border">
                  {entries.map((entry) => (
                    <li key={entry.id} className="grid min-w-0 gap-1 py-2.5">
                      <p className="text-sm wrap-anywhere whitespace-pre-wrap">{entry.content}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm text-muted-foreground">
                          <SettingsTime value={entry.createdAt} />
                        </span>
                        <RemoveSetting
                          label={t(m.memoryClear)}
                          description={t(
                            scope === "bot" ? m.memoryClearBotHint : m.memoryClearWorkspaceHint,
                          )}
                          item={entry.content}
                          remove={() => client.rpc.memories.remove({ memoryId: entry.id })}
                          onRemoved={refresh}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
    </SettingsSection>
  );
}

function MemoryEditor({
  bot,
  onCancel,
  onSaved,
}: {
  bot: Bot;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const action = useAction();
  const editor = useRef<HTMLTextAreaElement>(null);
  const descriptions = useId();
  const [scope, setScope] = useState<Scope>("bot");
  useLayoutEffect(() => editor.current?.focus(), []);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = String(new FormData(event.currentTarget).get("content")).trim();
    void action.perform(async () => {
      await client.rpc.memories.create({
        workspaceId: bot.workspaceId,
        botId: scope === "bot" ? bot.id : null,
        scope,
        content,
      });
      onSaved();
    });
  }

  return (
    <form
      aria-label={t(m.memoryAdd)}
      onSubmit={save}
      className="rounded-control border border-border bg-muted/35 p-3.5 sm:p-4"
    >
      <fieldset disabled={action.pending} className="grid min-w-0 gap-4">
        <SettingsField label={t(m.memoryContent)}>
          {(props) => (
            <Textarea {...props} ref={editor} name="content" required rows={3} maxLength={16_000} />
          )}
        </SettingsField>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">{t(m.memoryScope)}</legend>
          {scopes.map((value) => (
            <div key={value} className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2">
              <input
                id={`${descriptions}-${value}`}
                aria-describedby={`${descriptions}-${value}-hint`}
                type="radio"
                name="scope"
                value={value}
                checked={scope === value}
                onChange={() => setScope(value)}
                className="mt-1 size-4 accent-primary"
              />
              <div>
                <label className="text-sm font-medium" htmlFor={`${descriptions}-${value}`}>
                  {t(scopeCopy[value].label)}
                </label>
                <p id={`${descriptions}-${value}-hint`} className="text-sm text-muted-foreground">
                  {t(scopeCopy[value].hint)}
                </p>
              </div>
            </div>
          ))}
        </fieldset>
        <SettingsError error={action.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onCancel}>{t(m.botSettingsCancel)}</Button>
          <Button type="submit" variant="primary">
            {t(action.pending ? m.botSettingsSaving : m.memoryAdd)}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
