import type { AuthEmailMessage, AuthEmailSender } from "@kipivo/auth/server";

export type MailerConfig =
  | { kind: "resend"; apiKey: string; from: string }
  | { kind: "webhook"; url: string; secret?: string };

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function renderEmail(message: AuthEmailMessage) {
  switch (message.kind) {
    case "verify-email": {
      const greeting = message.name ? `Hi ${message.name},` : "Hi,";
      return {
        subject: "Verify your Kipivo email",
        text: `${greeting}\n\nVerify your email address by opening this link:\n${message.url}\n\nIf you did not create a Kipivo account, you can ignore this message.`,
        html: `<p>${escapeHtml(greeting)}</p><p>Verify your email address by opening the link below:</p><p><a href="${escapeHtml(message.url)}">Verify email</a></p><p>If you did not create a Kipivo account, you can ignore this message.</p>`,
      };
    }
    case "reset-password": {
      const greeting = message.name ? `Hi ${message.name},` : "Hi,";
      return {
        subject: "Reset your Kipivo password",
        text: `${greeting}\n\nReset your Kipivo password by opening this link:\n${message.url}\n\nIf you did not request a password reset, you can ignore this message.`,
        html: `<p>${escapeHtml(greeting)}</p><p>Reset your Kipivo password by opening the link below:</p><p><a href="${escapeHtml(message.url)}">Reset password</a></p><p>If you did not request a password reset, you can ignore this message.</p>`,
      };
    }
    case "magic-link":
      return {
        subject: "Sign in to Kipivo",
        text: `Sign in to Kipivo by opening this one-time link:\n${message.url}\n\nIf you did not request this link, you can ignore this message.`,
        html: `<p>Sign in to Kipivo by opening this one-time link:</p><p><a href="${escapeHtml(message.url)}">Sign in to Kipivo</a></p><p>If you did not request this link, you can ignore this message.</p>`,
      };
  }
}

export function createMailer(config: MailerConfig): AuthEmailSender {
  return async (message) => {
    const signal = AbortSignal.timeout(10_000);
    if (config.kind === "webhook") {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (config.secret) headers.authorization = `Bearer ${config.secret}`;
      const response = await fetch(config.url, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        redirect: "error",
        signal,
      });
      if (!response.ok) throw new Error("EMAIL_DELIVERY_FAILED");
      return;
    }

    const { subject, text, html } = renderEmail(message);
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: config.from, to: [message.to], subject, text, html }),
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new Error("EMAIL_DELIVERY_FAILED");
  };
}
