import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input, Notice } from "@kipivo/ui";
import { useState, type FormEvent } from "react";
import { authRequest } from "./auth";
import { AuthHeading, Landing } from "../../layouts/landing";

export function PasswordReset({ mode, token }: { mode: "request" | "reset"; token?: string }) {
  const locale = useLocale();
  const [status, setStatus] = useState<"pending" | "success" | "error">();
  const request = mode === "request";
  const copy = (message: typeof m.authForgot) => message({}, { locale });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setStatus("pending");
    try {
      if (request) await authRequest("request-password-reset", { email: form.get("email") });
      else await authRequest("reset-password", { token, newPassword: form.get("password") });
      setStatus("success");
      if (!request) window.history.replaceState(null, "", "/reset-password");
    } catch {
      setStatus("error");
    }
  }
  return (
    <Landing locale={locale}>
      <AuthHeading>{copy(request ? m.authForgot : m.authReset)}</AuthHeading>
      {status === "success" ? (
        <p role="status">{copy(request ? m.authResetSent : m.authResetSuccess)}</p>
      ) : !request && !token ? (
        <Notice>{copy(m.authResetFailed)}</Notice>
      ) : (
        <form
          method="post"
          onSubmit={(event) => void submit(event)}
          className="grid gap-3"
          aria-busy={status === "pending"}
        >
          <label className="grid gap-1.5 text-sm font-medium">
            {copy(request ? m.publicEmail : m.accountNewPassword)}
            {request ? (
              <Input name="email" type="email" autoComplete="email" required />
            ) : (
              <Input
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
              />
            )}
          </label>
          <Button type="submit" variant="primary" disabled={status === "pending"}>
            {copy(request ? m.authSendReset : m.authReset)}
          </Button>
        </form>
      )}
      {status === "error" && (
        <p role="alert" className="text-destructive">
          {copy(m.authResetFailed)}
        </p>
      )}
      <a className="w-fit text-sm font-medium underline-offset-4 hover:underline" href="/sign-in">
        {copy(m.publicSignIn)}
      </a>
    </Landing>
  );
}
