import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { RunnerLabelsInput, parseLabelInput } from "./runner-labels";
import { useHost } from "./host";
import { SnippetChoices } from "./console/snippets";
import type { KipivoClient } from "@kipivo/client/react";
import { FilePicker, useFileSelection } from "@kipivo/diff/attachments";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import {
  executorName,
  modelName,
  prompt as promptSchema,
  promptLinkText,
  promptMaxLength,
  type RunFlowMode,
} from "@kipivo/protocol";
import { Button, Card, Select, Textarea } from "@kipivo/ui";
import { useId, useState, type FormEvent } from "react";
import { AccountProfileSelect } from "./account-profile";
import { RunFlowSelect, useRunFlowPreference } from "./run-flow";
import { directPromptLink, shortPromptLink } from "./prompt-link-url";
import { useAction } from "@kipivo/diff/shared";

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
  requiredLabels?: string[];
}

export function CommandBar({
  projects,
  onDispatch,
  embedded,
  fileTarget,
  createPromptLink,
  initialPrompt = "",
}: {
  projects: readonly DispatchProject[];
  onDispatch: (input: DispatchInput) => void | Promise<void>;
  embedded?: boolean;
  initialPrompt?: string;
  createPromptLink?: KipivoClient["rpc"]["projects"]["createPromptLink"];
  fileTarget?: { files: KipivoClient["files"]; workspaceId: string };
}) {
  const { locale, t } = useLocale();
  const host = useHost();
  const id = useId();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [executor, setExecutor] = useState<string | null>(null);
  const [profile, setProfile] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(initialPrompt);
  const action = useAction();
  const [copiedLink, setCopiedLink] = useState(false);
  const [labelText, setLabelText] = useState("");
  const requiredLabels = parseLabelInput(labelText);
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
  const promptTooLong = prompt.length > promptMaxLength;
  const parsedPrompt = promptSchema.safeParse(prompt);
  const linkPrompt = promptLinkText.safeParse(prompt);
  const copyAction = useAction();

  async function dispatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !project ||
      !selected ||
      promptTooLong ||
      !parsedPrompt.success ||
      !requiredLabels.success ||
      attachments.busy
    )
      return;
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
          ...(requiredLabels.data.length ? { requiredLabels: requiredLabels.data } : {}),
          ...(fileTarget ? { fileIds: attachments.files.map((file) => file.id) } : {}),
        }),
      )
    ) {
      setPrompt("");
      attachments.clear();
    }
  }

  async function copyPromptLink() {
    if (!project || !linkPrompt.success || !host.promptLinkBase || !host.copyText) return;
    const base = host.promptLinkBase();
    if (
      await copyAction.perform(async () => {
        let url = directPromptLink(base, { project: project.id, text: linkPrompt.data });
        if (!url && createPromptLink && host.shortPromptLinkBase) {
          const { ref } = await createPromptLink({ projectId: project.id, text: linkPrompt.data });
          url = shortPromptLink(host.shortPromptLinkBase(), ref);
        }
        if (!url) throw new Error("Prompt Link unavailable");
        await host.copyText!(url);
      })
    )
      setCopiedLink(true);
  }

  const form = (
    <form
      {...(!action.pending ? attachments.events : undefined)}
      onSubmit={(event) => void dispatch(event)}
      className={embedded ? "grid min-w-0 gap-3" : "grid min-w-0 gap-3 p-4 sm:p-5"}
    >
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-prompt`} className="text-xs font-semibold text-muted-foreground">
          {t(m.commandPrompt)}
        </label>
        <Textarea
          id={`${id}-prompt`}
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value);
            setCopiedLink(false);
            copyAction.clearError();
          }}
          placeholder={t(m.commandPlaceholder)}
          className="min-h-28 resize-y bg-card leading-relaxed"
          aria-invalid={promptTooLong || undefined}
          aria-describedby={promptTooLong ? `${id}-prompt-length` : undefined}
          required
          disabled={action.pending}
        />
        {promptTooLong && (
          <p id={`${id}-prompt-length`} className="text-sm text-destructive" role="alert">
            {t(m.promptLinkTooLong)}
          </p>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
        <Select
          id={`${id}-project`}
          label={t(m.commandProject)}
          items={projects.map((item) => ({ value: item.id, label: item.name }))}
          value={project?.id ?? null}
          placeholder={t(m.commandSelectProject)}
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
          label={t(m.commandExecutor)}
          items={executors.map((item) => ({ value: item.name, label: item.name }))}
          value={selected?.name ?? null}
          placeholder={t(m.commandSelectExecutor)}
          disabled={action.pending || !executors.length}
          onValueChange={(value) => {
            setExecutor(value);
            setModel(null);
            setProfile("");
          }}
        />
        <Select
          id={`${id}-model`}
          label={t(m.commandModel)}
          items={[
            { value: "", label: t(m.commandDefaultModel) },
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
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">
          {t(m.routingRequiredLabels)}
        </summary>
        <div className="pt-2">
          <RunnerLabelsInput value={labelText} onChange={setLabelText} disabled={action.pending} />
        </div>
      </details>
      {fileTarget && (
        <SnippetChoices value={prompt} workspaceId={fileTarget.workspaceId} choose={setPrompt} />
      )}
      {fileTarget && (host.readDispatchClipboard || host.captureDispatchScreenshot) && (
        <div className="flex flex-wrap gap-2">
          {host.readDispatchClipboard && (
            <Button
              size="sm"
              disabled={action.pending}
              onClick={() =>
                void action.perform(async () => {
                  const clip = await host.readDispatchClipboard!();
                  setPrompt((current) =>
                    [current, clip].filter(Boolean).join("\n").slice(0, 32_000),
                  );
                })
              }
            >
              {t(m.spotlightClipboard)}
            </Button>
          )}
          {host.captureDispatchScreenshot && (
            <Button
              size="sm"
              disabled={action.pending || attachments.busy}
              onClick={() =>
                void action.perform(async () => {
                  const image = await host.captureDispatchScreenshot!();
                  if (image) await attachments.add([image]);
                })
              }
            >
              {t(m.spotlightScreenshot)}
            </Button>
          )}
        </div>
      )}
      {host.copyText && host.promptLinkBase && project && linkPrompt.success && (
        <Button
          type="button"
          size="sm"
          className="w-fit"
          disabled={copyAction.pending}
          onClick={() => void copyPromptLink()}
        >
          {t(copiedLink ? m.promptLinkCopied : m.promptLinkCopy)}
        </Button>
      )}
      {copyAction.error !== null && <p role="alert">{t(m.promptLinkCopyFailed)}</p>}
      {fileTarget && <FilePicker selection={attachments} disabled={action.pending} />}
      {!projects.length && (
        <p className="text-sm text-muted-foreground">{t(m.commandNoProjects)}</p>
      )}
      {project && !executors.length && (
        <p className="text-sm text-muted-foreground">{t(m.commandNoExecutors)}</p>
      )}
      {action.error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {actionErrorMessage(action.error, locale)}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        className="justify-self-end"
        disabled={
          action.pending ||
          attachments.busy ||
          !project ||
          !selected ||
          promptTooLong ||
          !parsedPrompt.success
        }
      >
        {t(action.pending ? m.commandDispatching : m.commandDispatch)}
      </Button>
    </form>
  );
  return embedded ? (
    form
  ) : (
    <Card>
      <h2 className="border-b border-border p-4 text-base font-semibold tracking-tight">
        {t(m.commandTitle)}
      </h2>
      {form}
    </Card>
  );
}
