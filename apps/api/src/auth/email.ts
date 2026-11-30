import { teamInvitationEmailBody, teamInvitationEmailSubject } from "@kipivo/i18n/messages";
import { integrationFetch } from "../integrations/network";

export interface EmailAdapter {
  sendPasswordReset(message: { to: string; url: string }): Promise<void>;
  sendWorkspaceInvitation?(message: {
    to: string;
    url: string;
    workspaceName: string;
  }): Promise<void>;
}

export function resendEmail(
  apiKey: string | undefined,
  from: string | undefined,
): EmailAdapter | undefined {
  if (!apiKey || !from) return;
  const endpoint = new URL("https://api.resend.com/emails");
  async function send(to: string, subject: string, text: string) {
    const call = integrationFetch(endpoint, AbortSignal.timeout(8_000));
    const response = await call(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to, subject, text }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Email delivery failed");
  }
  return {
    sendPasswordReset: ({ to, url }) =>
      send(
        to,
        "Reset your Kipivo password / 重置 Kipivo 密码",
        `Open this link to reset your Kipivo password. If you did not request this, ignore this email.\n打开以下链接重置 Kipivo 密码。如果不是你发起的请求，请忽略此邮件。\n\n${url}`,
      ),
    sendWorkspaceInvitation: ({ to, workspaceName: name, url }) =>
      send(
        to,
        teamInvitationEmailSubject({}, { locale: "en" }),
        [
          teamInvitationEmailBody({ name, url }, { locale: "en" }),
          teamInvitationEmailBody({ name, url }, { locale: "zh" }),
        ].join("\n\n"),
      ),
  };
}
