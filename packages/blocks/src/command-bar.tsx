import { SnippetChoices } from "./console/snippets";
import type { KipivoClient } from "@kipivo/client/react";
import { FilePicker, useFileSelection } from "./attachments";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import {
  executorName,
  modelName,
  prompt as promptSchema,
  type RunFlowMode,
} from "@kipivo/protocol";
import { Button, Select, Textarea } from "@kipivo/ui";
import { useId, useState, type FormEvent } from "react";
import { AccountProfileSelect } from "./account-profile";
import { RunFlowSelect, useRunFlowPreference } from "./run-flow";
import { Panel, useAction, useMessages } from "./shared";

export interface DispatchProject {
  id: string;
  name: string;
  executors: readonly {
    name: string;
    models?: readonly string[];
    profiles?: readonly string[];
    flowModes?: readonly RunFlowMode[];
  }[];
}
export interface DispatchInput {
  projectId: string;
  executor: string;
  model?: string;
  profile?: string;
  flowMode?: RunFlowMode;
  prompt: string;
  fileIds?: string[];
}

export function CommandBar({
  projects,
  onDispatch,
  embedded,
  fileTarget,
}: {
  projects: readonly DispatchProject[];
  onDispatch: (input: DispatchInput) => void | Promise<void>;
  embedded?: boolean;
  fileTarget?: { files: KipivoClient["files"]; workspaceId: string };
}) {
  const { t, locale } = useMessages();
  const id = useId();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [executor, setExecutor] = useState<string | null>(null);
  const [profile, setProfile] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const action = useAction();
  const attachments = useFileSelection(fileTarget);
  const project =
    projects.find((item) => item.id === projectId) ??
    (projects.length === 1 ? projects[0] : undefined);
  const executors = project?.executors ?? [];
  const selected =
    executors.find((item) => item.name === executor) ??
    (executors.length === 1 ? executors[0] : undefined);
  const models = selected?.models ?? [];
  const modes = selected?.flowModes ?? ["run"];
  const flow = useRunFlowPreference(modes);
  const currentModel = model && models.includes(model) ? model : null;
  const parsedPrompt = promptSchema.safeParse(prompt);

  async function dispatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project || !selected || !parsedPrompt.success || attachments.busy) return;
    const parsedExecutor = executorName.safeParse(selected.name);
    const parsedModel = currentModel ? modelName.safeParse(currentModel) : undefined;
    if (!parsedExecutor.success || parsedModel?.success === false) return;
    if (
      await action.perform(() =>
        onDispatch({
          projectId: project.id,
          executor: parsedExecutor.data,
          model: parsedModel?.data,
          profile: selected.profiles?.includes(profile) ? profile : undefined,
          ...(flow.value !== "run" && { flowMode: flow.value }),
          prompt: parsedPrompt.data,
          ...(fileTarget ? { fileIds: attachments.files.map((file) => file.id) } : {}),
        }),
      )
    ) {
      setPrompt("");
      attachments.clear();
    }
  }

  const form = (
    <form
      {...(!action.pending ? attachments.events : undefined)}
      onSubmit={(event) => void dispatch(event)}
      className={embedded ? "grid gap-4" : "grid gap-4 p-4 sm:p-5"}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
        <Select
          id={`${id}-project`}
          label={t("command.project")}
          items={projects.map((item) => ({ value: item.id, label: item.name }))}
          value={project?.id ?? null}
          placeholder={t("command.selectProject")}
          disabled={action.pending || !projects.length}
          onValueChange={(value) => {
            setProjectId(value);
            setExecutor(null);
            setModel(null);
            setProfile("");
          }}
        />
        <Select
          id={`${id}-executor`}
          label={t("command.executor")}
          items={executors.map((item) => ({ value: item.name, label: item.name }))}
          value={selected?.name ?? null}
          placeholder={t("command.selectExecutor")}
          disabled={action.pending || !executors.length}
          onValueChange={(value) => {
            setExecutor(value);
            setModel(null);
            setProfile("");
          }}
        />
        <Select
          id={`${id}-model`}
          label={t("command.model")}
          items={[
            { value: "", label: t("command.defaultModel") },
            ...models.map((name) => ({ value: name, label: name })),
          ]}
          value={currentModel ?? ""}
          disabled={action.pending || !models.length}
          onValueChange={setModel}
        />
        <AccountProfileSelect
          profiles={selected?.profiles}
          value={profile}
          onChange={setProfile}
          disabled={action.pending}
        />
        <RunFlowSelect modes={modes} {...flow} disabled={action.pending} />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-prompt`} className="text-xs font-semibold text-muted-foreground">
          {t("command.prompt")}
        </label>
        <Textarea
          id={`${id}-prompt`}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={t("command.placeholder")}
          maxLength={32_000}
          required
          disabled={action.pending}
        />
      </div>
      {fileTarget && (
        <SnippetChoices value={prompt} workspaceId={fileTarget.workspaceId} choose={setPrompt} />
      )}
      {fileTarget && <FilePicker selection={attachments} disabled={action.pending} />}
      {!projects.length && (
        <p className="text-sm text-muted-foreground">{t("command.noProjects")}</p>
      )}
      {project && !executors.length && (
        <p className="text-sm text-muted-foreground">{t("command.noExecutors")}</p>
      )}
      {action.error !== null && (
        <p role="alert" className="text-sm text-danger">
          {actionErrorMessage(action.error, locale)}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        className="justify-self-end"
        disabled={
          action.pending || attachments.busy || !project || !selected || !parsedPrompt.success
        }
      >
        {t(action.pending ? "command.dispatching" : "command.dispatch")}
      </Button>
    </form>
  );
  return embedded ? form : <Panel title={t("command.title")}>{form}</Panel>;
}
