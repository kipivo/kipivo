import type { RpcOutput } from "@kipivo/protocol";
import { Button, Input } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useHost } from "../../host";
import { useAction, useMessages } from "../../shared";
import { useConsole } from "../../console";
import {
  RemoveSetting,
  SettingsError,
  SettingsListStatus,
  SettingsSection,
  SettingsTime,
  type Bot,
} from "./shared";

type Link = RpcOutput["channels"]["createLink"];

const providerNames = {
  telegram: "channels.telegram",
  slack: "channels.slack",
  discord: "channels.discord",
  feishu: "channels.feishu",
} as const;
type Provider = keyof typeof providerNames;

export function BotChannelSettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const { copyText } = useHost();
  const action = useAction();
  const copy = useAction();
  const [selected, setSelected] = useState<Provider>();
  const [copied, setCopied] = useState(false);
  const commandHint = useId();
  const [pending, setPending] = useState<{
    link: Link;
    provider: Provider;
    knownBindings: ReadonlySet<string>;
  }>();
  const [expired, setExpired] = useState(false);
  const options = client.queries.channels(bot.workspaceId, bot.id);
  const providers = useQuery({
    queryKey: [...options.queryKey, "providers"],
    queryFn: ({ signal }) => client.rpc.channels.providers({ botId: bot.id }, { signal }),
  });
  const provider = selected && providers.data?.includes(selected) ? selected : providers.data?.[0];
  const hasNewBinding = (items: RpcOutput["channels"]["list"] | undefined) =>
    pending &&
    items?.some(
      ({ id, provider }) => provider === pending.provider && !pending.knownBindings.has(id),
    );
  const bindings = useQuery({
    ...options,
    refetchInterval: ({ state }) =>
      pending && !expired && !hasNewBinding(state.data) ? 5_000 : false,
  });
  const linked = hasNewBinding(bindings.data);
  const active = expired || linked ? undefined : pending;
  const command = active
    ? "/kipivo_link " + (active.provider === "discord" ? "code:" : "") + active.link.code
    : "";

  useEffect(() => {
    if (!active) return;
    const timeout = setTimeout(
      () => setExpired(true),
      Date.parse(active.link.expiresAt) - Date.now(),
    );
    return () => clearTimeout(timeout);
  }, [active]);

  function refresh() {
    void cache.invalidateQueries({ queryKey: options.queryKey });
  }

  function startLink() {
    if (!provider) return;
    void action.perform(async () => {
      const latest = await bindings.refetch({ throwOnError: true });
      const knownBindings = new Set(latest.data?.map(({ id }) => id));
      const link = await client.rpc.channels.createLink({ botId: bot.id, provider });
      setExpired(false);
      setCopied(false);
      copy.clearError();
      setPending({ link, knownBindings, provider });
    });
  }

  return (
    <SettingsSection
      title="botSettings.channels"
      description="botSettings.channelsHint"
      actions={
        <Button
          size="sm"
          variant="primary"
          disabled={!provider || action.pending || bindings.isPending}
          onClick={startLink}
        >
          {t(action.pending ? "telegram.generatingCode" : "telegram.generateCode")}
        </Button>
      }
    >
      <SettingsError error={action.error} />
      {providers.isError && (
        <SettingsListStatus
          error={providers.error}
          pending={false}
          retry={() => void providers.refetch()}
        />
      )}
      {providers.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("channels.disabled")}</p>
      )}
      {!!providers.data?.length && (
        <label className="grid max-w-xs gap-1.5 text-sm">
          {t("channels.provider")}
          <select
            className="h-9 rounded-control border border-line bg-raised px-2"
            value={provider}
            disabled={action.pending}
            onChange={(event) => {
              setSelected(providers.data.find((name) => name === event.target.value));
              setPending(undefined);
              setExpired(false);
            }}
          >
            {providers.data.map((name) => (
              <option key={name} value={name}>
                {t(providerNames[name])}
              </option>
            ))}
          </select>
        </label>
      )}
      {active && (
        <div className="grid min-w-0 gap-3 rounded-control border border-line bg-raised/35 p-3.5 sm:p-4">
          <p id={commandHint} className="text-sm">
            {t(active.provider === "telegram" ? "telegram.linkHint" : "channels.linkHint")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Input
              aria-labelledby={commandHint}
              className="flex-1 basis-44 font-mono"
              value={command}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
            {copyText && (
              <Button
                onClick={() =>
                  void copy.perform(async () => {
                    setCopied(false);
                    await copyText(command);
                    setCopied(true);
                  })
                }
              >
                {t("telegram.copyCommand")}
              </Button>
            )}
          </div>
          <SettingsError error={copy.error} />
          <p role="status" className="text-sm text-muted-foreground">
            {copied ? t("telegram.commandCopied") : t("channels.waiting")}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {t("telegram.expires")} <SettingsTime value={active.link.expiresAt} />
            </p>
            {!bindings.error && (
              <Button
                size="sm"
                disabled={bindings.isFetching}
                onClick={() => void bindings.refetch()}
              >
                {t("botSettings.refresh")}
              </Button>
            )}
          </div>
        </div>
      )}
      {!active && linked && (
        <p role="status" className="text-sm text-positive">
          {t("channels.linked")}
        </p>
      )}
      {!active && !linked && expired && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("telegram.expired")}
        </p>
      )}
      <SettingsListStatus
        pending={bindings.isPending}
        error={bindings.error}
        retry={() => void bindings.refetch()}
      />
      {bindings.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("channels.empty")}</p>
      )}
      {!!bindings.data?.length && (
        <ul role="list" className="divide-y divide-line border-y border-line">
          {bindings.data.map((binding) => (
            <li key={binding.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold wrap-anywhere">
                  {binding.label || t(providerNames[binding.provider])}
                </h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  <span className="tabular-nums">
                    {t(providerNames[binding.provider])} · {binding.chatId}
                  </span>
                </p>
              </div>
              <RemoveSetting
                label="telegram.unlink"
                description="telegram.unlinkHint"
                item={binding.label || binding.chatId}
                remove={async () => {
                  await client.rpc.channels.unbind({ bindingId: binding.id });
                  if (linked) setPending(undefined);
                }}
                onRemoved={refresh}
              />
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
