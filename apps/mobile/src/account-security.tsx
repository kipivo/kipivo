import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Modal, Switch, View } from "react-native";
import { clearLocalSession } from "./auth";
import { useMobileAuth } from "./auth-session";
import { clearLocalPushToken } from "./notifications";
import { useSession } from "./session";
import { Action, Body, Field, Screen, Section, useCopy } from "./ui";

const securityKey = ["account-security"] as const;
export function AccountSecurity() {
  const { client } = useSession();
  const { signedOut } = useMobileAuth();
  const t = useCopy();
  const cache = useQueryClient();
  const [mode, setMode] = useState<"password" | "delete">();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(false);
  const account = useQuery({
    queryKey: [...securityKey, "status"],
    queryFn: () => client.rpc.account.security({}),
  });
  const sessions = useQuery({
    queryKey: [...securityKey, "sessions"],
    queryFn: () => client.rpc.account.listSessions({}),
  });
  const refresh = () => cache.invalidateQueries({ queryKey: securityKey });
  const revoke = useMutation({
    mutationFn: (sessionId?: string) =>
      sessionId
        ? client.rpc.account.revokeSession({ sessionId })
        : client.rpc.account.revokeOtherSessions({}),
    onSuccess: refresh,
  });
  const change = useMutation({
    mutationFn: () =>
      client.rpc.account.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: revokeOthers,
      }),
    onSuccess: () => {
      close();
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      client.rpc.account.delete({
        confirm: "DELETE",
        password: account.data?.hasPassword ? current : undefined,
      }),
    onSuccess: async () => {
      close();
      const cleanup = await Promise.allSettled([clearLocalSession(), clearLocalPushToken()]);
      signedOut(cleanup.some((result) => result.status === "rejected"));
    },
  });
  function close() {
    setMode(undefined);
    setCurrent("");
    setNext("");
    setConfirm("");
    setRevokeOthers(false);
  }
  function open(value: "password" | "delete") {
    change.reset();
    remove.reset();
    setMode(value);
  }
  const deleting = mode === "delete";
  const busy = remove.isPending || change.isPending;
  return (
    <Section title={t("account.title")}>
      <Body>{t("account.sessions")}</Body>
      {sessions.data?.map((session) => (
        <View key={session.id} style={{ gap: 6 }}>
          <Body>
            {session.current
              ? t("account.current")
              : session.userAgent || t("account.unknownDevice")}
          </Body>
          <Body tone="muted">
            {[new Date(session.createdAt).toLocaleString(), session.ipAddress]
              .filter(Boolean)
              .join(" · ")}
          </Body>
          {!session.current && (
            <Action
              kind="secondary"
              label={t("account.revoke")}
              disabled={revoke.isPending}
              onPress={() => revoke.mutate(session.id)}
            />
          )}
        </View>
      ))}
      {sessions.data?.some((session) => !session.current) && (
        <Action
          kind="secondary"
          label={t("account.revokeOthers")}
          onPress={() => revoke.mutate(undefined)}
          disabled={revoke.isPending}
        />
      )}
      {account.data?.hasPassword && (
        <Action
          kind="secondary"
          label={t("account.changePassword")}
          onPress={() => open("password")}
        />
      )}
      <Action
        kind="secondary"
        label={t("account.delete")}
        disabled={!account.data}
        onPress={() => open("delete")}
      />
      {(account.isError || sessions.isError || revoke.isError) && (
        <Body tone="danger">{t("account.failed")}</Body>
      )}
      {change.isSuccess && <Body>{t("account.updated")}</Body>}
      <Modal
        visible={!!mode}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          if (!busy) close();
        }}
      >
        <Screen adjustForKeyboard includeTopInset>
          <Section title={t(deleting ? "account.delete" : "account.changePassword")}>
            {deleting && <Body tone="danger">{t("account.deleteNotice")}</Body>}
            {account.data?.hasPassword && (
              <Field
                label={t("account.currentPassword")}
                secureTextEntry
                autoComplete="current-password"
                maxLength={128}
                value={current}
                onChangeText={setCurrent}
              />
            )}
            {deleting ? (
              <Field
                label={t("account.deleteConfirm")}
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                value={confirm}
                onChangeText={setConfirm}
              />
            ) : (
              <>
                <Field
                  label={t("account.newPassword")}
                  secureTextEntry
                  autoComplete="new-password"
                  maxLength={128}
                  value={next}
                  onChangeText={setNext}
                />
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Switch
                    accessibilityLabel={t("account.revokeOthers")}
                    value={revokeOthers}
                    onValueChange={setRevokeOthers}
                  />
                  <Body>{t("account.revokeOthers")}</Body>
                </View>
              </>
            )}
            {(remove.isError || change.isError) && <Body tone="danger">{t("account.failed")}</Body>}
            <Action kind="secondary" label={t("account.cancel")} disabled={busy} onPress={close} />
            <Action
              label={t(deleting ? "account.delete" : "account.changePassword")}
              disabled={
                busy ||
                (!!account.data?.hasPassword && !current) ||
                (deleting ? confirm !== "DELETE" : next.length < 12)
              }
              onPress={() => (deleting ? remove.mutate() : change.mutate())}
            />
          </Section>
        </Screen>
      </Modal>
    </Section>
  );
}
