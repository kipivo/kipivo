import * as m from "@kipivo/i18n/messages";
import {
  issueProvider,
  issueSettings,
  webhookProvider,
  webhookSettings,
  type RpcOutput,
} from "@kipivo/protocol";
import { Button, Input, Textarea } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useConsole } from "../../console";
import { useHost } from "../../host";
import { useAction, useMessages } from "../../shared";
import type { Bot } from "./shared";

type Trigger = RpcOutput["webhooks"]["list"][number];
const providers = {
  github: "GitHub",
  sentry: "Sentry",
  generic: "",
  linear: "Linear",
  jira: "Jira",
};

export function BotWebhookSettings({ bot }: { bot: Bot }) {
  const { locale } = useMessages();
  const message = { locale };
  const { client } = useConsole();
  const cache = useQueryClient();
  const action = useAction();
  const [selected, setSelected] = useState<string>();
  const [key, setKey] = useState<{ id: string; secret: string }>();
  const queryKey = ["workspace", bot.workspaceId, "webhooks", bot.id];
  const list = useQuery({ queryKey, queryFn: () => client.rpc.webhooks.list({ botId: bot.id }) });
  const refresh = () => cache.invalidateQueries({ queryKey });
  if (!bot.defaultProjectId || bot.runtimeMode !== "runner_executor")
    return <p className="text-sm text-muted-foreground">{m.webhookUnavailable({}, message)}</p>;
  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{m.webhookTitle({}, message)}</h2>
      <p className="text-sm text-muted-foreground">{m.webhookIntro({}, message)}</p>
      {list.isError && <p role="alert">{m.webhookLoadFailed({}, message)}</p>}
      {action.error !== null && (
        <p role="alert" className="text-danger">
          {m.webhookActionFailed({}, message)}
        </p>
      )}
      <WebhookForm
        pending={action.pending}
        submit={(input) =>
          void action.perform(async () => {
            const created = await client.rpc.webhooks.create({ ...input, botId: bot.id });
            setKey({ id: created.id, secret: created.secret });
            setSelected(created.id);
            await refresh();
          })
        }
      />
      {list.data?.map((trigger) => (
        <article key={trigger.id} className="grid gap-2 rounded-control border border-line p-3">
          <button
            type="button"
            className="flex items-center justify-between gap-2 text-left font-medium"
            aria-expanded={selected === trigger.id}
            onClick={() => setSelected(selected === trigger.id ? undefined : trigger.id)}
          >
            <span>{providers[trigger.provider] || m.webhookGeneric({}, message)}</span>
            <span className="font-mono text-xs text-muted-foreground">
              ••••{trigger.secretHint}
            </span>
          </button>
          {selected === trigger.id && (
            <TriggerDetails
              trigger={trigger}
              secret={key?.id === trigger.id ? key.secret : undefined}
              bot={bot}
              pending={action.pending}
              update={(input) =>
                void action.perform(async () => {
                  const { provider: _provider, ...settings } = input;
                  await client.rpc.webhooks.update({ ...settings, triggerId: trigger.id });
                  await refresh();
                })
              }
              rotate={() =>
                void action.perform(async () => {
                  const rotated = await client.rpc.webhooks.rotate({ triggerId: trigger.id });
                  setKey({ id: rotated.id, secret: rotated.secret });
                  await refresh();
                })
              }
            />
          )}
        </article>
      ))}
    </section>
  );
}

function WebhookForm({
  trigger,
  pending,
  submit,
}: {
  trigger?: Trigger;
  pending: boolean;
  submit: (input: Pick<Trigger, "provider" | "eventFilter" | "promptTemplate" | "enabled">) => void;
}) {
  const { locale } = useMessages();
  const message = { locale };
  const id = useId();
  return (
    <form
      className="grid gap-2"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const provider = webhookProvider.safeParse(trigger?.provider ?? form.get("provider"));
        const parsed = webhookSettings.safeParse({
          eventFilter: {
            events: String(form.get("events") ?? "")
              .split(/[,\s]+/)
              .filter(Boolean),
          },
          promptTemplate: form.get("template"),
          enabled: form.get("enabled") === "on",
        });
        if (provider.success && parsed.success) submit({ ...parsed.data, provider: provider.data });
      }}
    >
      {!trigger && (
        <label className="grid gap-1 text-sm">
          {m.webhookProvider({}, message)}
          <select
            name="provider"
            defaultValue="github"
            className="min-h-8 rounded-control border border-line bg-panel px-2"
          >
            {webhookProvider.options.map((provider) => (
              <option key={provider} value={provider}>
                {providers[provider] || m.webhookGeneric({}, message)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="grid gap-1 text-sm" htmlFor={id + "-events"}>
        {m.webhookFilter({}, message)}
        <Input
          id={id + "-events"}
          name="events"
          defaultValue={trigger?.eventFilter.events.join(", ")}
          placeholder={m.webhookFilterPlaceholder({}, message)}
          maxLength={1_600}
          pattern="[a-zA-Z0-9_.,: \\-]*"
        />
      </label>
      <label className="grid gap-1 text-sm" htmlFor={id + "-template"}>
        {m.webhookTemplate({}, message)}
        <Textarea
          id={id + "-template"}
          name="template"
          rows={2}
          required
          maxLength={8_000}
          defaultValue={trigger?.promptTemplate ?? m.webhookDefaultPrompt({}, message)}
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="enabled" defaultChecked={trigger?.enabled ?? true} />
        {m.webhookEnable({}, message)}
      </label>
      <Button className="w-fit" size="sm" type="submit" disabled={pending}>
        {trigger ? m.webhookSave({}, message) : m.webhookAdd({}, message)}
      </Button>
    </form>
  );
}

function TriggerDetails({
  bot,
  trigger,
  secret,
  pending,
  update,
  rotate,
}: {
  bot: Bot;
  trigger: Trigger;
  secret?: string;
  pending: boolean;
  update: Parameters<typeof WebhookForm>[0]["submit"];
  rotate: () => void;
}) {
  const { client } = useConsole();
  const { copyText } = useHost();
  const { locale } = useMessages();
  const message = { locale };
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState("");
  const deliveries = useQuery({
    queryKey: ["workspace", bot.workspaceId, "webhook-deliveries", trigger.id],
    queryFn: () => client.rpc.webhooks.deliveries({ triggerId: trigger.id }),
    refetchInterval: 8_000,
  });
  const copy = async (value: string, field: string) => {
    await copyText?.(value);
    setCopied(field);
  };
  const statusLabel = {
    accepted: m.webhookAccepted,
    ignored: m.webhookIgnored,
    failed: m.webhookFailed,
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 text-xs wrap-anywhere">{trigger.url}</code>
        {copyText && (
          <Button size="sm" onClick={() => void copy(trigger.url, "url")}>
            {copied === "url" ? m.webhookCopied({}, message) : m.webhookCopyUrl({}, message)}
          </Button>
        )}
      </div>
      {secret && (
        <div className="grid gap-2 rounded-control border border-line p-2">
          <p className="text-sm">{m.webhookSignedSecret({}, message)}</p>
          <code className="text-xs wrap-anywhere">{secret}</code>
          {copyText && (
            <Button className="w-fit" size="sm" onClick={() => void copy(secret, "secret")}>
              {copied === "secret"
                ? m.webhookCopied({}, message)
                : m.webhookCopySecret({}, message)}
            </Button>
          )}
        </div>
      )}
      {trigger.provider === "generic" && (
        <p className="text-xs text-muted-foreground">{m.webhookGenericSigning({}, message)}</p>
      )}
      <WebhookForm key={trigger.id} trigger={trigger} pending={pending} submit={update} />
      {issueProvider.safeParse(trigger.provider).success && (
        <IssueSettingsForm trigger={trigger} workspaceId={bot.workspaceId} />
      )}
      {confirm && (
        <p role="status" className="text-sm">
          {m.webhookRotateConfirm({}, message)}
        </p>
      )}
      <Button
        className="w-fit"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (confirm) {
            rotate();
            setConfirm(false);
            setCopied("");
          } else setConfirm(true);
        }}
      >
        {m.webhookRotate({}, message)}
      </Button>
      <h3 className="font-medium">{m.webhookDeliveries({}, message)}</h3>
      {deliveries.data?.length === 0 && (
        <p className="text-sm">{m.webhookNoDeliveries({}, message)}</p>
      )}
      <ul className="grid gap-1 text-xs">
        {deliveries.data?.map((row) => (
          <li key={row.id} className="flex flex-wrap gap-2">
            <time dateTime={row.receivedAt}>{new Date(row.receivedAt).toLocaleString(locale)}</time>
            <span>{statusLabel[row.status]({}, message)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function IssueSettingsForm({ trigger, workspaceId }: { trigger: Trigger; workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const workspaces = useQuery(client.queries.workspaces());
  const action = useAction();
  if (workspaces.data?.find((item) => item.id === workspaceId)?.role !== "owner") return null;
  return (
    <form
      method="post"
      className="grid gap-2 border-t border-line pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        const element = event.currentTarget;
        const data = new FormData(element);
        const optional = (field: string) => String(data.get(field) ?? "").trim() || undefined;
        const issues = issueSettings.safeParse({
          target: data.get("target"),
          site: optional("site"),
          label: data.get("label"),
          transition: optional("transition"),
          commentEnabled: data.get("commentEnabled") === "on",
        });
        void action.perform(async () => {
          if (!issues.success) throw issues.error;
          await client.rpc.webhooks.configureIssues({
            triggerId: trigger.id,
            issues: issues.data,
            apiKey: optional("apiKey"),
          });
          const secret = element.elements.namedItem("apiKey");
          if (secret instanceof HTMLInputElement) secret.value = "";
          await cache.invalidateQueries({ queryKey: ["workspace", workspaceId, "webhooks"] });
        });
      }}
    >
      <h3 className="font-semibold">{t("issues.title")}</h3>
      <label className="grid gap-1 text-sm">
        {t(
          trigger.provider === "github"
            ? "issues.repository"
            : trigger.provider === "linear"
              ? "issues.team"
              : "issues.project",
        )}
        <Input
          name="target"
          defaultValue={trigger.issues?.target}
          readOnly={!!trigger.issues}
          required
        />
      </label>
      {trigger.provider === "jira" && (
        <label className="grid gap-1 text-sm">
          {t("issues.site")}
          <Input
            type="url"
            name="site"
            defaultValue={trigger.issues?.site}
            readOnly={!!trigger.issues}
            required
          />
        </label>
      )}
      <label className="grid gap-1 text-sm">
        {t(trigger.provider === "linear" ? "issues.labelId" : "issues.label")}
        <Input
          name="label"
          defaultValue={trigger.issues?.label ?? (trigger.provider === "linear" ? "" : "kipivo")}
          required
        />
      </label>
      <label className="grid gap-1 text-sm">
        {t(trigger.provider === "jira" ? "issues.jiraCredential" : "issues.credential")}
        <Input type="password" name="apiKey" autoComplete="off" />
      </label>
      <label className="flex gap-2 text-sm">
        <input
          type="checkbox"
          name="commentEnabled"
          defaultChecked={trigger.issues?.commentEnabled ?? false}
        />
        {t("issues.comments")}
      </label>
      <label className="grid gap-1 text-sm">
        {t("issues.transition")}
        <Input
          name="transition"
          defaultValue={trigger.issues?.transition}
          placeholder={trigger.provider === "github" ? "closed" : undefined}
        />
      </label>
      {action.error !== null && (
        <p role="alert" className="text-sm text-danger">
          {t("issues.failed")}
        </p>
      )}
      <Button type="submit" size="sm" className="w-fit" disabled={action.pending}>
        {t("issues.save")}
      </Button>
    </form>
  );
}
