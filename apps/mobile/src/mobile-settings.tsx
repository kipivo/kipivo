import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { CloudIcon, LaptopIcon } from "@kipivo/icons";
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
  const { t } = useLocale();
  const runners = useRunners(client, workspaceId);
  return (
    <Screen>
      <GroupedCard title={t(m.mobileRunners)}>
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
              icon={runner.kind === "sandbox" ? CloudIcon : LaptopIcon}
              accessory={
                <Badge
                  label={t(runner.online ? m.mobileOnline : m.mobileOffline)}
                  tone={runner.online ? "positive" : "muted"}
                />
              }
            />
          ))
        ) : (
          <EmptyState title={t(m.mobileNoRunners)} />
        )}
      </GroupedCard>
      <Action
        kind="secondary"
        label={t(m.mobileRefreshDevices)}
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
const effectLabels = {
  allow: m.settingsAllow,
  block: m.settingsBlock,
} satisfies Record<Effect, typeof m.settingsAllow>;
const targetLabels = {
  tool: m.approvalTargetTool,
  command: m.approvalTargetCommand,
  domain: m.approvalTargetDomain,
} satisfies Record<Target, typeof m.approvalTargetTool>;

export function ApprovalsScreen() {
  const { client, workspaceId } = useSession();
  const { t } = useLocale();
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
      <GroupedCard title={t(m.settingsRules)}>
        {rules.isPending ? (
          <Pending />
        ) : rules.isError ? (
          <LoadError retry={rules.refetch} />
        ) : rules.data.length ? (
          rules.data.map((rule) => (
            <GroupedRow
              key={rule.id}
              title={rule.target.value}
              detail={`${t(effectLabels[rule.effect])} · ${t(targetLabels[rule.target.kind])}`}
              accessory={
                <Action
                  kind="secondary"
                  label={t(m.settingsRemove)}
                  disabled={busy}
                  onPress={() => remove.mutate(rule.id)}
                />
              }
            />
          ))
        ) : (
          <EmptyState title={t(m.settingsNoRules)} />
        )}
      </GroupedCard>
      <SettingsError error={remove.error} />
      {editing ? (
        <>
          <GroupedCard title={t(m.settingsRuleEffect)}>
            {approvalEffect.options.map((option) => (
              <GroupedRow
                key={option}
                title={t(effectLabels[option])}
                selected={option === effect}
                onPress={busy ? undefined : () => setEffect(option)}
              />
            ))}
          </GroupedCard>
          <GroupedCard title={t(m.settingsRuleKind)}>
            {approvalTarget.shape.kind.options.map((option) => (
              <GroupedRow
                key={option}
                title={t(targetLabels[option])}
                selected={option === kind}
                onPress={busy ? undefined : () => setKind(option)}
              />
            ))}
          </GroupedCard>
          <Section>
            <Field
              label={t(m.settingsRuleValue)}
              value={value}
              onChangeText={setValue}
              editable={!busy}
              maxLength={4096}
              autoCapitalize="none"
            />
            <SettingsError error={add.error} />
            <Action
              label={t(m.settingsSave)}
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
              label={t(m.botSettingsCancel)}
              disabled={busy}
              onPress={() => setEditing(false)}
            />
          </Section>
        </>
      ) : (
        <Action
          label={t(m.settingsAdd)}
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
