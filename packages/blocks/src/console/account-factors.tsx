import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcInput } from "@kipivo/protocol";
import { Button, Input, Notice, Select } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { useHost } from "../host";
import { useConsole } from "./context";

type Security = { hasPassword: boolean; twoFactorEnabled?: boolean };
type Proof = NonNullable<RpcInput["account"]["delete"]["proof"]>;
type Action = RpcInput["account"]["startPasskeyProof"]["action"];
const enrollment = z.object({ totpURI: z.string(), backupCodes: z.array(z.string()) });
const passkeys = z.array(z.object({ id: z.string(), name: z.string().nullable().optional() }));

export function PasswordFactorFields({ password = true }: { password?: boolean }) {
  const { t } = useLocale();
  return (
    <>
      {password && (
        <label className="grid gap-1 text-sm">
          {t(m.accountCurrentPassword)}
          <Input
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={128}
            required
          />
        </label>
      )}
      <Select
        label={t(m.authFactorVerify)}
        name="factor"
        defaultValue="totp"
        items={[
          { value: "totp", label: t(m.authFactorCode) },
          { value: "recovery", label: t(m.authFactorRecoveryCode) },
        ]}
      />
      <Input
        aria-label={t(m.authFactorVerify)}
        name="code"
        autoComplete="one-time-code"
        maxLength={32}
        required
      />
    </>
  );
}

export function readFactor(form: FormData) {
  return {
    kind: form.get("factor") === "recovery" ? ("recovery" as const) : ("totp" as const),
    password: String(form.get("password") ?? ""),
    code: String(form.get("code") ?? "").trim(),
  };
}

export function usePasskeyProof() {
  const { client } = useConsole();
  return async (action: Action): Promise<Extract<Proof, { kind: "passkey" }>> => {
    const { startAuthentication } = await import("@simplewebauthn/browser");
    const optionsJSON = await client.rpc.account.startPasskeyProof({ action });
    const response = await startAuthentication({ optionsJSON });
    const { token } = await client.rpc.account.finishPasskeyProof({
      action,
      challenge: optionsJSON.challenge,
      response: { ...response },
    });
    return { kind: "passkey", token };
  };
}

export function AccountFactors({
  account,
  workspaceId,
  refresh,
}: {
  account: Security;
  workspaceId: string;
  refresh: () => Promise<void>;
}) {
  const { webAuth, openBrowserSecurity } = useHost();
  const { client } = useConsole();
  const { t } = useLocale();
  const verifyPasskey = usePasskeyProof();
  const [mode, setMode] = useState<"enable" | "disable" | "add">();
  const [removeId, setRemoveId] = useState<string>();
  const [setup, setSetup] = useState<z.infer<typeof enrollment> & { qr: string }>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const list = useQuery({
    queryKey: ["account-security", "passkeys"],
    queryFn: async () => passkeys.parse(await webAuth?.("passkey/list-user-passkeys")),
    enabled: !!webAuth,
  });
  function run(operation: () => Promise<unknown>) {
    setPending(true);
    setFailed(false);
    void operation()
      .catch(() => setFailed(true))
      .finally(() => setPending(false));
  }
  if (!webAuth)
    return (
      openBrowserSecurity && (
        <div className="grid justify-items-start gap-2 border-t border-border pt-3">
          <Button disabled={pending} onClick={() => run(() => openBrowserSecurity(workspaceId))}>
            {t(m.authOpenBrowserSecurity)}
          </Button>
          {failed && <Notice>{t(m.accountFailed)}</Notice>}
        </div>
      )
    );
  const request = webAuth;
  const supportsPasskey = typeof PublicKeyCredential !== "undefined";
  async function manage({ token }: { token?: string }) {
    const headers = token ? { "x-kipivo-passkey-proof": token } : undefined;
    if (removeId) await request("passkey/delete-passkey", { id: removeId }, headers);
    else {
      const { startRegistration } = await import("@simplewebauthn/browser");
      const optionsJSON = (await request("passkey/generate-register-options")) as Parameters<
        typeof startRegistration
      >[0]["optionsJSON"];
      const response = await startRegistration({ optionsJSON });
      await request("passkey/verify-registration", { response }, headers);
    }
    setRemoveId(undefined);
    setMode(undefined);
    await list.refetch();
  }
  async function apply(form?: FormData) {
    if (mode === "enable") {
      if (setup) {
        await request("two-factor/verify-totp", { code: String(form?.get("code") ?? "") });
        window.location.reload();
        return;
      }
      const result = enrollment.parse(
        await request("two-factor/enable", {
          ...(account.hasPassword && { password: String(form?.get("password") ?? "") }),
        }),
      );
      const { default: qr } = await import("qrcode");
      setSetup({ ...result, qr: await qr.toDataURL(result.totpURI, { margin: 2 }) });
      return;
    }
    const action =
      mode === "disable" ? "disable_2fa" : removeId ? "remove_passkey" : "enroll_passkey";
    const proof = form ? readFactor(form) : await verifyPasskey(action);
    if (mode === "disable") {
      await client.rpc.account.disableTwoFactor({ proof });
      setMode(undefined);
      await refresh();
    } else {
      const grant =
        proof.kind === "passkey"
          ? proof
          : await client.rpc.account.preparePasskeyManagement({
              action: removeId ? "remove_passkey" : "enroll_passkey",
              proof: { ...proof, password: account.hasPassword ? proof.password : undefined },
            });
      await manage(grant);
    }
  }
  return (
    <section className="grid gap-3 border-t border-border pt-3">
      <h3 className="font-medium">{t(m.authTwoFactor)}</h3>
      {account.twoFactorEnabled && (
        <p className="text-sm text-muted-foreground">{t(m.authTwoFactorEnabled)}</p>
      )}
      <Button
        className="justify-self-start"
        onClick={() => {
          setRemoveId(undefined);
          setMode(account.twoFactorEnabled ? "disable" : "enable");
        }}
      >
        {t(account.twoFactorEnabled ? m.authTwoFactorDisable : m.authTwoFactorEnable)}
      </Button>
      <h3 className="font-medium">{t(m.authPasskeys)}</h3>
      {list.data?.map((key) => (
        <div key={key.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {key.name || t(m.authPasskeyUnnamed)}
          <Button
            size="sm"
            disabled={pending}
            onClick={() => {
              setMode(undefined);
              setRemoveId(key.id);
              if (!account.twoFactorEnabled)
                run(async () => {
                  await request("passkey/delete-passkey", { id: key.id });
                  setRemoveId(undefined);
                  await list.refetch();
                });
            }}
          >
            {t(m.authPasskeyRemove)}
          </Button>
        </div>
      ))}
      {supportsPasskey && (
        <Button
          className="justify-self-start"
          disabled={pending}
          onClick={() => {
            setRemoveId(undefined);
            if (account.twoFactorEnabled) setMode("add");
            else run(() => manage({}));
          }}
        >
          {t(m.authPasskeyAdd)}
        </Button>
      )}
      {(mode || (removeId && account.twoFactorEnabled)) && (
        <form
          className="grid max-w-md gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            run(() => apply(values));
          }}
        >
          {mode === "enable" ? (
            setup ? (
              <>
                <img src={setup.qr} alt={t(m.authScanAuthenticator)} className="size-48" />
                <p className="text-sm">{t(m.authSaveRecoveryCodes)}</p>
                <pre className="rounded-control bg-muted p-3 font-mono text-sm">
                  {setup.backupCodes.join("\n")}
                </pre>
                <label className="grid gap-1 text-sm">
                  {t(m.authFactorCode)}
                  <Input
                    name="code"
                    maxLength={6}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    required
                  />
                </label>
              </>
            ) : (
              account.hasPassword && (
                <label className="grid gap-1 text-sm">
                  {t(m.accountCurrentPassword)}
                  <Input name="password" type="password" autoComplete="current-password" required />
                </label>
              )
            )
          ) : (
            (account.hasPassword || mode !== "disable") && (
              <PasswordFactorFields password={account.hasPassword} />
            )
          )}
          <div className="flex flex-wrap gap-2">
            {(mode !== "disable" || account.hasPassword) && (
              <Button type="submit" variant="primary" disabled={pending}>
                {t(m.authFactorVerify)}
              </Button>
            )}
            {mode !== "enable" && supportsPasskey && (
              <Button disabled={pending} onClick={() => run(() => apply())}>
                {t(m.authPasskeyVerify)}
              </Button>
            )}
            <Button
              disabled={pending}
              onClick={() => {
                setMode(undefined);
                setRemoveId(undefined);
                setSetup(undefined);
              }}
            >
              {t(m.accountCancel)}
            </Button>
          </div>
        </form>
      )}
      {(failed || list.isError) && <Notice>{t(m.accountFailed)}</Notice>}
    </section>
  );
}
