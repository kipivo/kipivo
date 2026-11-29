import { integrationFetch } from "../integrations/network";

export interface EmailAdapter {
  sendPasswordReset(message: { to: string; url: string }): Promise<void>;
}

export function resendEmail(
  apiKey: string | undefined,
  from: string | undefined,
): EmailAdapter | undefined {
  if (!apiKey || !from) return;
  const endpoint = new URL("https://api.resend.com/emails");
  return {
    async sendPasswordReset({ to, url }) {
      const call = integrationFetch(endpoint, AbortSignal.timeout(8_000));
      const response = await call(endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from,
          to,
          subject: "Reset your Kipivo password / 重置 Kipivo 密码",
          text: `Open this link to reset your Kipivo password. If you did not request this, ignore this email.\n打开以下链接重置 Kipivo 密码。如果不是你发起的请求，请忽略此邮件。\n\n${url}`,
        }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Password reset email delivery failed");
    },
  };
}
