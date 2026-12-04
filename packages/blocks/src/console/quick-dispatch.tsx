import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { prompt, type PromptLink } from "@kipivo/protocol";
import { Button, Select, Textarea } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { FilePicker, useFileSelection } from "@kipivo/diff/attachments";
import { useHost } from "../host";
import { Notice } from "../notice";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";
import { PromptDispatch } from "./prompt-dispatch";

export function QuickDispatch({ link, done }: { link?: PromptLink; done: () => void }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const id = useId();
  const list = useQuery(client.queries.workspaces());
  const [selected, setSelected] = useState<string>();
  const [target, setTarget] = useState<"project" | "bot">("project");
  const workspace = list.data?.find((item) => item.id === selected) ?? list.data?.[0];
  if (link) return <PromptDispatch link={link} done={done} />;
  if (list.isPending) return <Notice>{t(m.promptLinkLoading)}</Notice>;
  if (!workspace) return <Notice>{t(m.promptLinkInvalid)}</Notice>;
  return (
    <section className="grid min-w-0 gap-4 bg-background p-4 sm:p-5">
      <Select
        id={id + "-workspace"}
        label={t(m.spotlightWorkspace)}
        items={list.data!.map(({ id, name }) => ({ value: id, label: name }))}
        value={workspace.id}
        onValueChange={setSelected}
      />
      <Select
        id={id + "-target"}
        label={t(m.spotlightTarget)}
        value={target}
        items={[
          { value: "project", label: t(m.commandProject) },
          { value: "bot", label: t(m.spotlightBot) },
        ]}
        onValueChange={setTarget}
      />
      {target === "bot" ? (
        <BotDraft key={workspace.id} workspaceId={workspace.id} done={done} />
      ) : (
        <Dispatch key={workspace.id} workspaceId={workspace.id} onDispatched={done} detached />
      )}
    </section>
  );
}

function BotDraft({ workspaceId, done }: { workspaceId: string; done: () => void }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const id = useId();
  const host = useHost();
  const [botId, setBotId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const list = useQuery(client.queries.bots(workspaceId));
  const action = useAction();
  const attachments = useFileSelection({ workspaceId, files: client.files });
  const bots = list.data ?? [];
  const target = bots.find((bot) => bot.id === botId) ?? (bots.length === 1 ? bots[0] : undefined);
  return (
    <form
      className="grid min-w-0 gap-3"
      {...attachments.events}
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = prompt.safeParse(text);
        if (!target || !parsed.success || attachments.busy) return;
        void action.perform(async () => {
          await client.rpc.messages.send({
            botId: target.id,
            content: parsed.data,
            fileIds: attachments.files.map((file) => file.id),
          });
          setText("");
          attachments.clear();
          done();
        });
      }}
    >
      <Select
        id={id + "-bot"}
        label={t(m.spotlightBot)}
        value={target?.id ?? null}
        onValueChange={setBotId}
        items={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
      />
      <label className="grid gap-1 text-sm">
        {t(m.commandPrompt)}
        <Textarea
          value={text}
          maxLength={32_000}
          className="min-h-28 bg-muted leading-relaxed"
          rows={4}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {host.readDispatchClipboard && (
          <Button
            size="sm"
            onClick={() =>
              void action.perform(async () => {
                const clip = await host.readDispatchClipboard!();
                setText((current) => [current, clip].filter(Boolean).join("\n").slice(0, 32_000));
              })
            }
          >
            {t(m.spotlightClipboard)}
          </Button>
        )}
        {host.captureDispatchScreenshot && (
          <Button
            size="sm"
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
      <FilePicker selection={attachments} disabled={action.pending} />
      {action.error !== null && <p role="alert">{t(m.spotlightFailed)}</p>}
      <Button
        type="submit"
        variant="primary"
        disabled={!target || !prompt.safeParse(text).success || action.pending || attachments.busy}
      >
        {t(m.commandDispatch)}
      </Button>
    </form>
  );
}
