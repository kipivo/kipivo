import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { botFields, botTemplate, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Button, Dialog, Input, Textarea, useToast } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useMessages } from "../shared";
import { useConsole } from "../console";
import { consolePaths } from "../console-paths";

const templates = ["review", "bug", "daily", "ui"] as const;

export function CreateBot({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [executor, setExecutor] = useState("");
  const [imported, setImported] = useState<RpcOutput["bots"]["template"]>();
  const [fileError, setFileError] = useState(false);
  const [reading, setReading] = useState(false);
  const [selected, setSelected] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const { locale, t } = useMessages();
  const toast = useToast();
  const cache = useQueryClient();
  const projects = useQuery({ ...client.queries.projects(workspaceId), enabled: open });
  const runners = useQuery({ ...client.queries.runners(workspaceId), enabled: open });
  const executors = [
    ...new Set(runners.data?.flatMap((run) => run.capabilities?.executors ?? [])),
  ].sort();
  const create = useMutation({
    mutationFn: (input: RpcInput["bots"]["create"]) =>
      imported
        ? client.rpc.bots.importTemplate({
            workspaceId,
            template: {
              ...imported,
              name: input.name,
              rolePrompt: input.rolePrompt,
              defaultExecutor: input.defaultExecutor,
            },
          })
        : client.rpc.bots.create(input),
    onSuccess: (bot) => {
      cache.setQueryData(client.queries.bot(workspaceId, bot.id).queryKey, bot);
      cache.setQueryData(client.queries.bots(workspaceId).queryKey, (list) => [
        ...(list ?? []),
        bot,
      ]);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      toast({ title: t("bot.created") });
      setOpen(false);
      void navigate(consolePaths.bot(workspaceId, bot.id));
    },
  });
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="primary"
        onClick={() => {
          create.reset();
          setName("");
          setInstructions("");
          setExecutor("");
          setImported(undefined);
          setSelected("");
          setFileError(false);
          setOpen(true);
        }}
      >
        {t("bot.new")}
      </Button>
      <Dialog
        title={t("bot.new")}
        open={open}
        onOpenChange={(next) => {
          if (!create.isPending && !reading) setOpen(next);
        }}
        returnFocus={trigger}
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (create.isPending || reading) return;
            const fields = new FormData(event.currentTarget);
            const read = (key: string) => String(fields.get(key) ?? "").trim();
            const name = read("name");
            const rolePrompt = read("rolePrompt");
            const defaultExecutor = read("defaultExecutor");
            if (!name || !rolePrompt || !defaultExecutor) return;
            create.mutate({
              workspaceId,
              name,
              rolePrompt,
              defaultExecutor,
              defaultProjectId: read("project") || null,
            });
          }}
        >
          <label className="grid gap-1 text-sm font-medium">
            {t("template.title")}
            <select
              className="min-h-10 rounded-control border border-line bg-panel px-3 text-sm"
              value={selected}
              disabled={reading}
              onChange={(event) => {
                const value = templates.find((key) => key === event.target.value);
                setSelected(value ?? "");
                setImported(undefined);
                setFileError(false);
                setName(value ? t(`template.${value}`) : "");
                setInstructions(value ? t(`template.${value}Prompt`) : "");
              }}
            >
              <option value="">{t("template.blank")}</option>
              {templates.map((key) => (
                <option key={key} value={key}>
                  {t(`template.${key}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t("template.import")}
            <Input
              type="file"
              accept=".json,application/json"
              disabled={reading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                setReading(true);
                setFileError(false);
                void (async () => {
                  try {
                    if (file.size > 512 * 1024) throw new Error();
                    const template = botTemplate.parse(JSON.parse(await file.text()));
                    setImported(template);
                    setSelected("");
                    setName(template.name);
                    setInstructions(template.rolePrompt);
                    setExecutor(template.defaultExecutor);
                  } catch {
                    setFileError(true);
                  } finally {
                    setReading(false);
                  }
                })();
              }}
            />
          </label>
          {fileError && (
            <p role="alert" className="text-sm text-danger">
              {t("template.invalid")}
            </p>
          )}
          <label className="grid gap-1 text-sm font-medium">
            {t("bot.name")}
            <Input
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={botFields.shape.name.maxLength ?? undefined}
              required
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t("bot.instructions")}
            <Textarea
              name="rolePrompt"
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              maxLength={32_000}
              required
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t("command.executor")}
            <Input
              name="defaultExecutor"
              value={executor}
              onChange={(event) => setExecutor(event.target.value)}
              list={`${formId}-executors`}
              maxLength={80}
              required
            />
          </label>
          <datalist id={`${formId}-executors`}>
            {executors.map((executor) => (
              <option key={executor} value={executor} />
            ))}
          </datalist>
          <label className="grid gap-1 text-sm font-medium">
            {t("bot.defaultProject")}
            <select
              disabled={!!imported}
              name="project"
              className="min-h-10 rounded-control border border-line bg-panel px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary"
            >
              <option value="">{t("bot.noDefaultProject")}</option>
              {projects.data?.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          {create.error && (
            <p className="text-sm text-danger" role="alert">
              {actionErrorMessage(create.error, locale)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)} disabled={create.isPending || reading}>
              {t("approval.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending || reading}>
              {t("bot.create")}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
