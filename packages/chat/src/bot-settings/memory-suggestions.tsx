import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { suggestionContent, type RpcOutput } from "@kipivo/protocol";
import { Button, Textarea } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "@kipivo/blocks";
import { useAction } from "@kipivo/diff/shared";
import { SettingsError, SettingsField, SettingsListStatus } from "@kipivo/blocks/chat-support";

type Suggestion = RpcOutput["memories"]["listSuggestions"][number];

export function MemorySuggestions({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const query = useQuery({
    queryKey: [...keys.workspace(workspaceId), "memorySuggestions"],
    queryFn: ({ signal }) => client.rpc.memories.listSuggestions({ workspaceId }, { signal }),
  });
  const pending = query.data?.filter((item) => item.status === "pending");
  return (
    <section className="grid gap-2 border-t border-border pt-3">
      <h3 className="text-sm font-semibold">{t(m.memorySuggestions)}</h3>
      <SettingsListStatus
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      />
      {pending &&
        (pending.length ? (
          <ul className="grid gap-3">
            {pending.map((suggestion) => (
              <li key={suggestion.id}>
                <SuggestionForm suggestion={suggestion} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t(m.memoryNoSuggestions)}</p>
        ))}
    </section>
  );
}

function SuggestionForm({ suggestion }: { suggestion: Suggestion }) {
  const { t } = useLocale();
  const { client } = useConsole();
  const cache = useQueryClient();
  const action = useAction();
  const [draft, setDraft] = useState<string>();
  const content = draft ?? suggestion.suggestedContent;
  const valid = suggestionContent.safeParse(content);
  return (
    <form
      className="grid gap-2 rounded-control border border-border bg-muted p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid.success) return;
        void resolve("accept", valid.data);
      }}
    >
      <p className="text-xs font-medium text-muted-foreground">
        {t(suggestion.targetKind === "skill" ? m.memorySuggestionSkill : m.memorySuggestionMemory)}
      </p>
      <SettingsField label={t(m.memoryContent)}>
        {(props) => (
          <Textarea
            {...props}
            required
            rows={3}
            maxLength={suggestionContent.maxLength ?? undefined}
            value={content}
            disabled={action.pending}
            onChange={(event) => setDraft(event.target.value)}
          />
        )}
      </SettingsField>
      <SettingsError error={action.error} />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          type="button"
          disabled={action.pending}
          onClick={() => void resolve("dismiss")}
        >
          {t(m.memoryDismissSuggestion)}
        </Button>
        <Button
          size="sm"
          type="submit"
          variant="primary"
          disabled={action.pending || !valid.success}
        >
          {t(m.memoryAcceptSuggestion)}
        </Button>
      </div>
    </form>
  );

  async function resolve(decision: "accept" | "dismiss", editedContent?: string) {
    await action.perform(async () => {
      await client.rpc.memories.resolveSuggestion({
        suggestionId: suggestion.id,
        decision,
        editedContent,
      });
      await cache.invalidateQueries({ queryKey: keys.workspace(suggestion.workspaceId) });
    });
  }
}
