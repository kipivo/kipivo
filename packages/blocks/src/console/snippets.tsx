import { keys } from "@kipivo/client/react";
import { builtInSnippets } from "@kipivo/i18n/copy";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Button, Input, Textarea } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useMessages } from "../shared";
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
  const { t } = useMessages();
  if (prefix === undefined) return null;
  const options = new Map<string, Entry>(builtInSnippets(t).map((entry) => [entry.slug, entry]));
  for (const entry of custom.data ?? []) options.set(entry.slug, entry);
  const matching = [...options.values()].filter(({ slug }) => slug.startsWith(prefix)).slice(0, 8);
  if (!matching.length) return null;
  return (
    <ul
      aria-label={t("snippets.select")}
      className="grid max-h-52 gap-1 overflow-auto rounded-control border border-line bg-panel p-1"
    >
      {matching.map(({ slug, title, template }) => (
        <li key={slug}>
          <button
            type="button"
            className="flex w-full flex-wrap gap-2 rounded-control px-2 py-1.5 text-left text-sm hover:bg-raised focus-visible:outline-2 focus-visible:outline-primary"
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
  const { t } = useMessages();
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
    <section className="grid gap-3 rounded-panel border border-line p-4">
      <h2 className="font-semibold">{t("snippets.title")}</h2>
      {(save.isError || remove.isError || entries.isError) && (
        <p role="alert" className="text-sm text-danger">
          {t("settings.failed")}
        </p>
      )}
      <ul className="grid gap-1">
        {entries.data?.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-wrap items-center gap-2 border-b border-line pb-1 text-sm"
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
              {t("botSettings.edit")}
            </Button>
            <Button size="sm" disabled={remove.isPending} onClick={() => remove.mutate(entry.id)}>
              {t("files.delete")}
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
          {t("snippets.add")}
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
            {t("snippets.slug")}
            <Input
              name="slug"
              pattern="[a-z0-9][a-z0-9-]{0,39}"
              defaultValue={edit?.slug}
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            {t("snippets.label")}
            <Input name="title" maxLength={200} defaultValue={edit?.title} required />
          </label>
          <label className="grid gap-1 text-sm">
            {t("snippets.template")}
            <Textarea name="template" maxLength={32_000} defaultValue={edit?.template} required />
          </label>
          <select
            name="scope"
            aria-label={t("snippets.title")}
            defaultValue={edit?.scope ?? "personal"}
            className="rounded-control border border-line bg-panel p-2 text-sm"
          >
            <option value="personal">{t("snippets.personal")}</option>
            <option value="workspace">{t("snippets.workspace")}</option>
          </select>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {t("botSettings.save")}
            </Button>
            <Button
              disabled={save.isPending}
              onClick={() => {
                setEdit(undefined);
                setCreating(false);
              }}
            >
              {t("botSettings.cancel")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
