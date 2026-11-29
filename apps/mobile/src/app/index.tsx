import { useProjects, useRunners } from "@kipivo/client/react";
import { useRouter } from "expo-router";
import { useState } from "react";
import { AccountSecurity } from "../account-security";
import { signOutSession } from "../auth";
import { useMobileAuth } from "../auth-session";
import { enablePush, unregisterPush } from "../notifications";
import { AccountUsageSettings } from "../settings-usage";
import { useSession } from "../session";
import { Action, Badge, Body, LoadError, Pending, Row, Screen, Section, useCopy } from "../ui";

export default function Projects() {
  const { client, workspaceId } = useSession();
  const projects = useProjects(client, workspaceId);
  const runners = useRunners(client, workspaceId);
  const t = useCopy();
  const router = useRouter();
  return (
    <Screen>
      <Row title={t("bot.title")} onPress={() => router.push("/bots")} />
      <Section title={t("mobile.projects")}>
        {projects.isPending ? (
          <Pending />
        ) : projects.isError ? (
          <LoadError retry={projects.refetch} />
        ) : !projects.data.length ? (
          <Body tone="muted">{t("mobile.emptyProjects")}</Body>
        ) : (
          projects.data.map((project) => (
            <Row
              key={project.id}
              title={project.name}
              detail={project.defaultBranch}
              onPress={() =>
                router.push({
                  pathname: "/projects/[projectId]",
                  params: { projectId: project.id },
                })
              }
            />
          ))
        )}
      </Section>
      <Section title={t("mobile.runners")}>
        {runners.isPending ? (
          <Pending />
        ) : runners.isError ? (
          <LoadError retry={runners.refetch} />
        ) : !runners.data.length ? (
          <Body tone="muted">{t("mobile.noRunners")}</Body>
        ) : (
          runners.data.map((runner) => (
            <Row
              key={runner.id}
              title={runner.name}
              badge={
                <Badge
                  label={t(runner.online ? "mobile.online" : "mobile.offline")}
                  tone={runner.online ? "positive" : "muted"}
                />
              }
            />
          ))
        )}
      </Section>
      <AccountUsageSettings />
      <AccountSecurity />
      <Settings />
    </Screen>
  );
}

function Settings() {
  const t = useCopy();
  const { client } = useSession();
  const { signedOut } = useMobileAuth();
  const [result, setResult] = useState<Awaited<ReturnType<typeof enablePush>> | "error">();
  const [busy, setBusy] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const messages = {
    enabled: "mobile.notifyEnabled",
    denied: "mobile.notifyDisabled",
    unavailable: "mobile.notifyUnavailable",
    error: "mobile.notifyError",
  } as const;
  async function enable() {
    setBusy(true);
    try {
      setResult(await enablePush(client.rpc));
    } catch {
      setResult("error");
    } finally {
      setBusy(false);
    }
  }
  async function signOut() {
    setBusy(true);
    setSignOutError(false);
    try {
      // The push token requires a live session to unregister.
      const pushRemoved = await unregisterPush(client.rpc).then(
        () => true,
        () => false,
      );
      const revoked = await signOutSession();
      signedOut(!pushRemoved || !revoked);
    } catch {
      setSignOutError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={t("mobile.settings")}>
      <Action
        kind="secondary"
        label={t("mobile.notify")}
        disabled={busy}
        onPress={() => void enable()}
      />
      {result && <Body tone={result === "error" ? "danger" : "muted"}>{t(messages[result])}</Body>}
      <Action
        kind="secondary"
        label={t("mobile.logout")}
        disabled={busy}
        onPress={() => void signOut()}
      />
      {signOutError && <Body tone="danger">{t("mobile.logoutError")}</Body>}
    </Section>
  );
}
