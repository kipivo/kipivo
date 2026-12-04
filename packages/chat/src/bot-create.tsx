import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { botFields, botTemplate, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Badge, Button, Dialog, Input, Textarea, useToast, Select } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useConsole } from "@kipivo/blocks";
import { consolePaths } from "@kipivo/blocks/console-paths";
import { FileInput } from "@kipivo/diff/attachments";

const templates = ["review", "bug", "daily", "ui"] as const;
const templateCopy = {
  review: { label: m.templateReview, prompt: m.templateReviewPrompt },
  bug: { label: m.templateBug, prompt: m.templateBugPrompt },
  daily: { label: m.templateDaily, prompt: m.templateDailyPrompt },
  ui: { label: m.templateUi, prompt: m.templateUiPrompt },
};

export function CreateBot({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [executor, setExecutor] = useState("");
  const [projectId, setProjectId] = useState("");
  const [runtimeMode, setRuntimeMode] = useState<"runner_executor" | "cloud_pi">("runner_executor");
  const [imported, setImported] = useState<{
    template: RpcOutput["bots"]["template"];
    filename: string;
  }>();
  const [fileError, setFileError] = useState(false);
  const [reading, setReading] = useState(false);
  const [selected, setSelected] = useState<(typeof templates)[number] | "">("");
  const trigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const { locale, t } = useLocale();
  const toast = useToast();
  const cache = useQueryClient();
  const projects = useQuery({ ...client.queries.projects(workspaceId), enabled: open });
  const runners = useQuery({ ...client.queries.runners(workspaceId), enabled: open });
  const runtime = useQuery({
    queryKey: [...keys.workspace(workspaceId), "bot-runtime-options"],
    queryFn: ({ signal }) => client.rpc.bots.runtimeOptions({ workspaceId }, { signal }),
    enabled: open,
  });
  const cloudEnabled = runtime.data?.cloudEnabled === true;
  const activeRuntimeMode = cloudEnabled ? runtimeMode : "runner_executor";
  const executors = [
    ...new Set(runners.data?.flatMap((run) => run.capabilities?.executors ?? [])),
  ].sort();
  const create = useMutation({
    mutationFn: (input: RpcInput["bots"]["create"]) =>
      imported
        ? client.rpc.bots.importTemplate({
            workspaceId,
            template: {
              ...imported.template,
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
      toast({ title: t(m.botCreated) });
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
          setProjectId("");
          setRuntimeMode("runner_executor");
          setImported(undefined);
          setSelected("");
          setFileError(false);
          setOpen(true);
        }}
      >
        {t(m.botNew)}
      </Button>
      <Dialog
        title={t(m.botNew)}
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
              defaultProjectId: projectId || null,
              runtimeMode: activeRuntimeMode,
            });
          }}
        >
          <Select
            label={t(m.templateTitle)}
            value={selected}
            disabled={reading}
            items={[
              { value: "", label: t(m.templateBlank) },
              ...templates.map((value) => ({
                value,
                label: t(templateCopy[value].label),
              })),
            ]}
            onValueChange={(value) => {
              setSelected(value);
              setImported(undefined);
              setFileError(false);
              setName(value ? t(templateCopy[value].label) : "");
              setInstructions(value ? t(templateCopy[value].prompt) : "");
            }}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <FileInput
              label={t(m.templateImport)}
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
                    setImported({ template, filename: file.name });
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
            {imported && (
              <Badge className="min-w-0 leading-normal wrap-anywhere">{imported.filename}</Badge>
            )}
          </div>
          {fileError && (
            <p role="alert" className="text-sm text-destructive">
              {t(m.templateInvalid)}
            </p>
          )}
          <label className="grid gap-1 text-sm font-medium">
            {t(m.botName)}
            <Input
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={botFields.shape.name.maxLength ?? undefined}
              required
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t(m.botInstructions)}
            <Textarea
              name="rolePrompt"
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              maxLength={32_000}
              required
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            {t(m.commandExecutor)}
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
          {cloudEnabled && !imported && (
            <Select
              label={t(m.botSettingsRuntime)}
              value={activeRuntimeMode}
              onValueChange={(value) =>
                setRuntimeMode(value === "cloud_pi" ? "cloud_pi" : "runner_executor")
              }
              items={[
                { value: "runner_executor", label: t(m.botRuntimeLocal) },
                { value: "cloud_pi", label: t(m.botRuntimeCloud) },
              ]}
            />
          )}
          <div className="grid gap-1.5">
            <Select
              label={t(m.botDefaultProject)}
              disabled={!!imported}
              value={projectId}
              onValueChange={setProjectId}
              items={[
                { value: "", label: t(m.botNoDefaultProject) },
                ...(projects.data ?? []).map((project) => ({
                  value: project.id,
                  label: project.name,
                })),
              ]}
            />
            {!imported && activeRuntimeMode === "runner_executor" && !projectId && (
              <p className="text-xs text-muted-foreground">{t(m.botLocalNeedsProject)}</p>
            )}
          </div>
          {create.error && (
            <p className="text-sm text-destructive" role="alert">
              {actionErrorMessage(create.error, locale)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)} disabled={create.isPending || reading}>
              {t(m.approvalCancel)}
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending || reading}>
              {t(m.botCreate)}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
