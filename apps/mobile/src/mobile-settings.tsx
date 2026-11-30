import { useRunners } from "@kipivo/client/react";
import { approvalEffect, approvalTarget } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AccountSecurity } from "./account-security";
import { SettingsError, useSettingsMutation } from "./bots/settings/controls";
import { MemoryScopePanel } from "./bots/settings/memory";
import { useSession } from "./session";
import { AccountUsageSettings } from "./settings-usage";
import {
  Action,
  Badge,
  EmptyState,
  Field,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Screen,
  Section,
  useCopy,
} from "./ui";

export function AccountScreen() {
  return (
    <Screen>
      <AccountSecurity />
    </Screen>
  );
}

export function UsageScreen() {
  return (
    <Screen>
      <AccountUsageSettings showApproval={false} />
    </Screen>
  );
}

export function RunnersScreen() {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const runners = useRunners(client, workspaceId);
  return (
    <Screen>
      <GroupedCard title={t("mobile.runners")}>
        {runners.isPending ? (
          <Pending />
        ) : runners.isError ? (
          <LoadError retry={runners.refetch} />
        ) : runners.data.length ? (
          runners.data.map((runner) => (
            <GroupedRow
              key={runner.id}
              title={runner.name}
              detail={runner.capabilities?.executors.join(", ")}
              icon={runner.kind === "sandbox" ? "cloud" : "computer"}
              accessory={
                <Badge
                  label={t(runner.online ? "mobile.online" : "mobile.offline")}
                  tone={runner.online ? "positive" : "muted"}
                />
              }
            />
          ))
        ) : (
          <EmptyState title={t("mobile.noRunners")} />
        )}
      </GroupedCard>
      <Action
        kind="secondary"
        label={t("mobile.refreshDevices")}
        disabled={runners.isFetching}
        onPress={() => void runners.refetch()}
      />
    </Screen>
  );
}

export function WorkspaceMemoryScreen() {
  const { client, workspaceId } = useSession();
  return (
    <Screen adjustForKeyboard>
      <MemoryScopePanel client={client} workspaceId={workspaceId} scope="workspace" />
    </Screen>
  );
}

type Target = (typeof approvalTarget.shape.kind.options)[number];
type Effect = (typeof approvalEffect.options)[number];

export function ApprovalsScreen() {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<Target>("tool");
  const [effect, setEffect] = useState<Effect>("allow");
  const [value, setValue] = useState("");
  const rules = useQuery(client.queries.approvalRules(workspaceId));
  const remove = useSettingsMutation(workspaceId, (ruleId: string) =>
    client.rpc.approvalRules.remove({ ruleId }),
  );
  const add = useSettingsMutation(workspaceId, (target: { kind: Target; value: string }) =>
    client.rpc.approvalRules.upsert({ workspaceId, target, effect }),
  );
  const target = approvalTarget.safeParse({ kind, value });
  const busy = add.isPending || remove.isPending;
  return (
    <Screen adjustForKeyboard>
      <AccountUsageSettings showUsage={false} />
      <GroupedCard title={t("settings.rules")}>
        {rules.isPending ? (
          <Pending />
        ) : rules.isError ? (
          <LoadError retry={rules.refetch} />
        ) : rules.data.length ? (
          rules.data.map((rule) => (
            <GroupedRow
              key={rule.id}
              title={rule.target.value}
              detail={`${t(`settings.${rule.effect}`)} · ${t(`approval.target.${rule.target.kind}`)}`}
              accessory={
                <Action
                  kind="secondary"
                  label={t("settings.remove")}
                  disabled={busy}
                  onPress={() => remove.mutate(rule.id)}
                />
              }
            />
          ))
        ) : (
          <EmptyState title={t("settings.noRules")} />
        )}
      </GroupedCard>
      <SettingsError error={remove.error} />
      {editing ? (
        <>
          <GroupedCard title={t("settings.ruleEffect")}>
            {approvalEffect.options.map((option) => (
              <GroupedRow
                key={option}
                title={t(`settings.${option}`)}
                selected={option === effect}
                onPress={busy ? undefined : () => setEffect(option)}
              />
            ))}
          </GroupedCard>
          <GroupedCard title={t("settings.ruleKind")}>
            {approvalTarget.shape.kind.options.map((option) => (
              <GroupedRow
                key={option}
                title={t(`approval.target.${option}`)}
                selected={option === kind}
                onPress={busy ? undefined : () => setKind(option)}
              />
            ))}
          </GroupedCard>
          <Section>
            <Field
              label={t("settings.ruleValue")}
              value={value}
              onChangeText={setValue}
              editable={!busy}
              maxLength={4096}
              autoCapitalize="none"
            />
            <SettingsError error={add.error} />
            <Action
              label={t("settings.save")}
              disabled={busy || !target.success}
              onPress={() => {
                if (target.success)
                  add.mutate(target.data, {
                    onSuccess: () => {
                      setValue("");
                      setEditing(false);
                    },
                  });
              }}
            />
            <Action
              kind="secondary"
              label={t("botSettings.cancel")}
              disabled={busy}
              onPress={() => setEditing(false)}
            />
          </Section>
        </>
      ) : (
        <Action
          label={t("settings.add")}
          disabled={busy}
          onPress={() => {
            add.reset();
            setEditing(true);
          }}
        />
      )}
    </Screen>
  );
}
