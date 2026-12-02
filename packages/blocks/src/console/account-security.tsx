import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  AccountFactors,
  PasswordFactorFields,
  readFactor,
  usePasskeyProof,
} from "./account-factors";
import type { RpcInput } from "@kipivo/protocol";
import { AlertDialog, Button, Checkbox, Input, Notice } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { useHost } from "../host";
import { useConsole } from "./context";

const queries = ["account-security"] as const;

export function AccountSecurity({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const host = useHost();
  const verifyPasskey = usePasskeyProof();
  const cache = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const account = useQuery({
    queryKey: [...queries, "status"],
    queryFn: () => client.rpc.account.security({}),
  });
  const sessions = useQuery({
    queryKey: [...queries, "sessions"],
    queryFn: () => client.rpc.account.listSessions({}),
  });
  const refresh = () => cache.invalidateQueries({ queryKey: queries });
  const revoke = useMutation({
    mutationFn: (sessionId?: string) =>
      sessionId
        ? client.rpc.account.revokeSession({ sessionId })
        : client.rpc.account.revokeOtherSessions({}),
    onSuccess: refresh,
  });
  const change = useMutation({
    mutationFn: (input: RpcInput["account"]["changePassword"]) =>
      client.rpc.account.changePassword(input),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: async (input: {
      password?: string;
      proof?: RpcInput["account"]["delete"]["proof"];
      passkey?: boolean;
    }) => {
      const proof = input.passkey ? await verifyPasskey("delete") : input.proof;
      return client.rpc.account.delete({ confirm: "DELETE", password: input.password, proof });
    },
    onSuccess: () => (host.accountDeleted ?? host.signOut)?.(),
  });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  function password(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    change.mutate(
      {
        currentPassword: String(data.get("current")),
        newPassword: String(data.get("next")),
        revokeOtherSessions: data.has("revoke"),
      },
      { onSuccess: () => form.reset() },
    );
  }
  function removeAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (data.get("confirm") !== "DELETE") return;
    const password = data.get("password");
    if (account.data?.twoFactorEnabled) remove.mutate({ proof: readFactor(data) });
    else remove.mutate({ password: typeof password === "string" ? password : undefined });
  }
  return (
    <section className="grid gap-4 rounded-panel border border-border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{t(m.accountTitle)}</h2>
      <div className="grid gap-3">
        <h3 className="text-sm font-medium">{t(m.accountSessions)}</h3>
        <ul className="grid gap-2">
          {sessions.data?.map((session) => (
            <li
              key={session.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-sm"
            >
              <div className="min-w-0 break-all">
                <p>{session.userAgent || t(m.accountUnknownDevice)}</p>
                <p className="text-muted-foreground">
                  {[date.format(new Date(session.createdAt)), session.ipAddress]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              {session.current ? (
                <span className="text-muted-foreground">{t(m.accountCurrent)}</span>
              ) : (
                <Button disabled={revoke.isPending} onClick={() => revoke.mutate(session.id)}>
                  {t(m.accountRevoke)}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Button
          className="justify-self-start"
          disabled={revoke.isPending || !sessions.data?.some((session) => !session.current)}
          onClick={() => revoke.mutate(undefined)}
        >
          {t(m.accountRevokeOthers)}
        </Button>
      </div>
      {account.data?.hasPassword && (
        <form method="post" className="grid max-w-md gap-2" onSubmit={password}>
          <h3 className="text-sm font-medium">{t(m.accountChangePassword)}</h3>
          <label className="grid gap-1 text-sm">
            {t(m.accountCurrentPassword)}
            <Input
              type="password"
              name="current"
              autoComplete="current-password"
              maxLength={128}
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            {t(m.accountNewPassword)}
            <Input
              type="password"
              name="next"
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              required
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox name="revoke" />
            {t(m.accountRevokeOthers)}
          </label>
          <Button type="submit" disabled={change.isPending} className="justify-self-start">
            {t(m.accountChangePassword)}
          </Button>
          {change.isSuccess && (
            <p role="status" className="text-sm">
              {t(m.accountUpdated)}
            </p>
          )}
        </form>
      )}
      {(account.isError || sessions.isError || change.isError || revoke.isError) && (
        <Notice>{t(m.accountFailed)}</Notice>
      )}
      {account.data && (
        <AccountFactors account={account.data} workspaceId={workspaceId} refresh={refresh} />
      )}
      <Button
        ref={deleteButton}
        className="justify-self-start text-destructive"
        disabled={!account.data}
        onClick={() => {
          remove.reset();
          setConfirming(true);
        }}
      >
        {t(m.accountDelete)}
      </Button>
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!remove.isPending) setConfirming(open);
        }}
        title={t(m.accountDelete)}
        description={t(m.accountDeleteNotice)}
        returnFocus={deleteButton}
        initialFocus={cancelButton}
      >
        <form method="post" className="grid gap-3" onSubmit={removeAccount}>
          {account.data?.twoFactorEnabled && account.data.hasPassword && <PasswordFactorFields />}
          {!account.data?.twoFactorEnabled && account.data?.hasPassword && (
            <label className="grid gap-1 text-sm">
              {t(m.accountCurrentPassword)}
              <Input
                type="password"
                name="password"
                autoComplete="current-password"
                maxLength={128}
                required
              />
            </label>
          )}
          <label className="grid gap-1 text-sm">
            {t(m.accountDeleteConfirm)}
            <Input name="confirm" autoComplete="off" required pattern="DELETE" />
          </label>
          {remove.isError && (
            <Notice>
              {t(
                (remove.error as { data?: { code?: unknown } }).data?.code ===
                  "workspace_ownership_transfer_required"
                  ? m.teamTransferRequired
                  : m.accountFailed,
              )}
            </Notice>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              ref={cancelButton}
              type="button"
              disabled={remove.isPending}
              onClick={() => setConfirming(false)}
            >
              {t(m.accountCancel)}
            </Button>
            {account.data?.twoFactorEnabled &&
              host.webAuth &&
              typeof PublicKeyCredential !== "undefined" && (
                <Button
                  disabled={remove.isPending}
                  onClick={(event) => {
                    const confirm = event.currentTarget.form?.elements.namedItem("confirm");
                    if (confirm instanceof HTMLInputElement && confirm.reportValidity())
                      remove.mutate({ passkey: true });
                  }}
                >
                  {t(m.authPasskeyVerify)}
                </Button>
              )}
            {(!account.data?.twoFactorEnabled || account.data.hasPassword) && (
              <Button type="submit" disabled={remove.isPending} className="text-destructive">
                {t(m.accountDelete)}
              </Button>
            )}
          </div>
        </form>
      </AlertDialog>
    </section>
  );
}
