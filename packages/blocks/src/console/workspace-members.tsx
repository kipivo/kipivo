import { keys } from "@kipivo/client/react";
import { workspaceRole, type RpcOutput } from "@kipivo/protocol";
import { Button, Dialog, Input, Notice } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { consolePaths } from "../console-paths";
import { useHost } from "../host";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { control } from "./settings-field";

type Member = RpcOutput["workspaces"]["listMembers"][number];
type Action =
  | { type: "role"; userId: string; role: Member["role"] }
  | { type: "remove"; userId: string; self: boolean }
  | { type: "transfer"; userId: string }
  | { type: "delete" };

const roleLabels = {
  owner: "team.roleOwner",
  maintainer: "team.roleMaintainer",
  member: "team.roleMember",
} as const;

export function WorkspaceMembers({ workspaceId }: { workspaceId: string }) {
  const { client, navigation } = useConsole();
  const account = useHost().account;
  const { t } = useMessages();
  const cache = useQueryClient();
  const [confirm, setConfirm] = useState<Action>();
  const workspaces = useQuery(client.queries.workspaces());
  const current = workspaces.data?.find(({ id }) => id === workspaceId);
  const isOwner = current?.role === "owner";
  const isTeam = current?.isPersonal === false;
  const listKey = [...keys.workspace(workspaceId), "members"];
  const members = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => client.rpc.workspaces.listMembers({ workspaceId }, { signal }),
    enabled: isTeam,
  });
  const write = useMutation({
    mutationFn(action: Action) {
      switch (action.type) {
        case "role":
          return client.rpc.workspaces.updateMemberRole({
            workspaceId,
            userId: action.userId,
            role: action.role,
          });
        case "remove":
          return client.rpc.workspaces.removeMember({ workspaceId, userId: action.userId });
        case "transfer":
          return client.rpc.workspaces.transferOwnership({ workspaceId, toUserId: action.userId });
        case "delete":
          return client.rpc.workspaces.delete({ workspaceId });
      }
    },
    async onSuccess(_result, action) {
      setConfirm(undefined);
      await Promise.all([
        cache.invalidateQueries({ queryKey: client.queries.workspaces().queryKey }),
        cache.invalidateQueries({ queryKey: listKey }),
      ]);
      if (action.type === "delete" || (action.type === "remove" && action.self))
        await navigation.navigate(consolePaths.home);
    },
  });
  if (!isTeam) return null;
  const confirmationTitle = confirm?.type === "delete" ? t("team.delete") : t("team.transfer");
  return (
    <section className="grid gap-3 rounded-panel border border-line p-4">
      <h2 className="font-semibold">{t("team.members")}</h2>
      {members.isError && (
        <Notice retry={() => void members.refetch()}>{t("team.actionFailed")}</Notice>
      )}
      {members.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("mobile.loading")}
        </p>
      )}
      <ul className="grid gap-2">
        {members.data?.map((member) => {
          const primary = member.userId === current.primaryOwnerId;
          const self =
            !!account?.email && account.email.toLowerCase() === member.email.toLowerCase();
          return (
            <li
              key={member.userId}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2"
            >
              <div className="min-w-0 wrap-anywhere text-sm">
                <p className="font-medium">{member.name}</p>
                <p className="text-muted-foreground">{member.email}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isOwner && !primary ? (
                  <select
                    className={control}
                    aria-label={`${t("team.role")} — ${member.name}`}
                    value={member.role}
                    disabled={write.isPending}
                    onChange={(event) => {
                      const role = workspaceRole.parse(event.target.value);
                      write.mutate({ type: "role", userId: member.userId, role });
                    }}
                  >
                    {workspaceRole.options.map((role) => (
                      <option key={role} value={role}>
                        {t(roleLabels[role])}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {t(primary ? "team.primaryOwner" : roleLabels[member.role])}
                  </span>
                )}
                {!primary && current.isPrimaryOwner && member.role === "owner" && (
                  <Button
                    size="sm"
                    onClick={() => setConfirm({ type: "transfer", userId: member.userId })}
                  >
                    {t("team.transfer")}
                  </Button>
                )}
                {!primary && (isOwner || self) && (
                  <Button
                    size="sm"
                    disabled={write.isPending}
                    onClick={() => write.mutate({ type: "remove", userId: member.userId, self })}
                  >
                    {t(self ? "team.leave" : "team.remove")}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {isOwner && <InvitationForm workspaceId={workspaceId} />}
      {isOwner && (
        <Button
          className="justify-self-start"
          size="sm"
          onClick={() => setConfirm({ type: "delete" })}
        >
          {t("team.delete")}
        </Button>
      )}
      {write.isError && !confirm && <Notice>{t("team.actionFailed")}</Notice>}
      {confirm && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(undefined);
          }}
          title={confirmationTitle}
          description={t(confirm.type === "delete" ? "team.deleteNotice" : "team.transferNotice")}
        >
          <Button disabled={write.isPending} onClick={() => write.mutate(confirm)}>
            {confirmationTitle}
          </Button>
          {write.isError && <Notice>{t("team.actionFailed")}</Notice>}
        </Dialog>
      )}
    </section>
  );
}

function InvitationForm({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { copyText } = useHost();
  const { t } = useMessages();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const invite = useMutation({
    mutationFn: (form: FormData) =>
      client.rpc.workspaces.inviteMember({
        workspaceId,
        email: String(form.get("email") ?? ""),
        role: form.get("role") === "maintainer" ? "maintainer" : "member",
        sendEmail: form.has("sendEmail"),
      }),
  });
  return (
    <form
      className="grid gap-2 border-b border-line pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        setCopied(false);
        setCopyError(false);
        invite.mutate(new FormData(event.currentTarget));
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          {t("team.email")}
          <Input type="email" name="email" required />
        </label>
        <label className="grid gap-1 text-sm">
          {t("team.role")}
          <select className={control} name="role">
            <option value="member">{t("team.roleMember")}</option>
            <option value="maintainer">{t("team.roleMaintainer")}</option>
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="sendEmail" />
        {t("team.sendEmail")}
      </label>
      <Button type="submit" className="justify-self-start" disabled={invite.isPending}>
        {t("team.invite")}
      </Button>
      {invite.isError && <Notice>{t("team.actionFailed")}</Notice>}
      {invite.data && (
        <div className="grid gap-2 text-sm">
          <p role="status">
            {t(invite.data.emailSent ? "team.emailSent" : "team.invitationReady")}
          </p>
          <Input readOnly aria-label={t("team.invitationTitle")} value={invite.data.url} />
          {copyText && (
            <Button
              className="justify-self-start"
              type="button"
              onClick={() => {
                const url = invite.data.url;
                void Promise.resolve()
                  .then(() => copyText(url))
                  .then(
                    () => {
                      setCopyError(false);
                      setCopied(true);
                    },
                    () => {
                      setCopied(false);
                      setCopyError(true);
                    },
                  );
              }}
            >
              {t("team.copyInvite")}
            </Button>
          )}
          {copied && <p role="status">{t("team.copied")}</p>}
          {copyError && <Notice>{t("team.actionFailed")}</Notice>}
        </div>
      )}
    </form>
  );
}
