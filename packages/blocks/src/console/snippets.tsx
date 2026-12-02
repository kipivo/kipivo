import { builtInSnippets, useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Button, Input, Textarea, Select } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "./context";

type Entry = { slug: string; title: string; template: string };
function useSnippets(workspaceId: string | undefined, enabled: boolean) {
  const { client } = useConsole();
  return useQuery({
    queryKey: [...keys.workspace(workspaceId ?? ""), "snippets"],
    queryFn: ({ signal }) => client.rpc.snippets.list({ workspaceId: workspaceId! }, { signal }),
    enabled: enabled && !!workspaceId,
  });
}

export function SnippetChoices({
  value,
  workspaceId,
  choose,
}: {
  value: string;
  workspaceId?: string;
  choose: (prompt: string) => void;
}) {
  const prefix = /^\/([a-z0-9-]*)$/i.exec(value.trim())?.[1]?.toLowerCase();
  const custom = useSnippets(workspaceId, prefix !== undefined);
  const { locale, t } = useLocale();
  if (prefix === undefined) return null;
  const options = new Map<string, Entry>(
    builtInSnippets(locale).map((entry) => [entry.slug, entry]),
  );
  for (const entry of custom.data ?? []) options.set(entry.slug, entry);
  const matching = [...options.values()].filter(({ slug }) => slug.startsWith(prefix)).slice(0, 8);
  if (!matching.length) return null;
  return (
    <ul
      aria-label={t(m.snippetsSelect)}
      className="grid max-h-52 gap-1 overflow-auto rounded-control border border-border bg-card p-1"
    >
      {matching.map(({ slug, title, template }) => (
        <li key={slug}>
          <button
            type="button"
            className="flex w-full flex-wrap gap-2 rounded-control px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
            onClick={() => choose(template)}
          >
            <span className="font-mono text-primary">/{slug}</span>
            <span>{title}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

type Snippet = RpcOutput["snippets"]["list"][number];
export function SnippetSettings({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const cache = useQueryClient();
  const entries = useSnippets(workspaceId, true);
  const [edit, setEdit] = useState<Snippet>();
  const [creating, setCreating] = useState(false);
  const refresh = () =>
    cache.invalidateQueries({
      queryKey: entries.data
        ? [...keys.workspace(workspaceId), "snippets"]
        : keys.workspace(workspaceId),
    });
  const save = useMutation({
    mutationFn: (input: RpcInput["snippets"]["create"]) =>
      edit
        ? client.rpc.snippets.update({ ...input, snippetId: edit.id })
        : client.rpc.snippets.create(input),
    onSuccess: () => {
      setEdit(undefined);
      setCreating(false);
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (snippetId: string) => client.rpc.snippets.remove({ workspaceId, snippetId }),
    onSuccess: refresh,
  });
  return (
    <section className="grid gap-3 rounded-panel border border-border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{t(m.snippetsTitle)}</h2>
      {(save.isError || remove.isError || entries.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {t(m.settingsFailed)}
        </p>
      )}
      <ul className="grid gap-1">
        {entries.data?.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-wrap items-center gap-2 border-b border-border pb-1 text-sm"
          >
            <span className="flex-1">
              <code>/{entry.slug}</code> {entry.title}
            </span>
            <Button
              size="sm"
              onClick={() => {
                save.reset();
                setEdit(entry);
                setCreating(false);
              }}
            >
              {t(m.botSettingsEdit)}
            </Button>
            <Button size="sm" disabled={remove.isPending} onClick={() => remove.mutate(entry.id)}>
              {t(m.fileLibraryDelete)}
            </Button>
          </li>
        ))}
      </ul>
      {!creating && !edit && (
        <Button
          className="justify-self-start"
          onClick={() => {
            save.reset();
            setCreating(true);
          }}
        >
          {t(m.snippetsAdd)}
        </Button>
      )}
      {(creating || edit) && (
        <form
          key={edit?.id ?? "new"}
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const read = (key: string) => String(fields.get(key) ?? "").trim();
            save.mutate({
              workspaceId,
              slug: read("slug"),
              title: read("title"),
              template: read("template"),
              scope: read("scope") === "workspace" ? "workspace" : "personal",
            });
          }}
        >
          <label className="grid gap-1 text-sm">
            {t(m.snippetsSlug)}
            <Input
              name="slug"
              pattern="[a-z0-9][a-z0-9-]{0,39}"
              defaultValue={edit?.slug}
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            {t(m.snippetsLabel)}
            <Input name="title" maxLength={200} defaultValue={edit?.title} required />
          </label>
          <label className="grid gap-1 text-sm">
            {t(m.snippetsTemplate)}
            <Textarea name="template" maxLength={32_000} defaultValue={edit?.template} required />
          </label>
          <Select
            name="scope"
            aria-label={t(m.snippetsTitle)}
            defaultValue={edit?.scope ?? "personal"}
            items={[
              { value: "personal", label: t(m.snippetsPersonal) },
              { value: "workspace", label: t(m.snippetsWorkspace) },
            ]}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {t(m.botSettingsSave)}
            </Button>
            <Button
              disabled={save.isPending}
              onClick={() => {
                setEdit(undefined);
                setCreating(false);
              }}
            >
              {t(m.botSettingsCancel)}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
