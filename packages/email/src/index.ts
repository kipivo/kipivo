import nodemailer from "nodemailer";
import { z } from "zod";
import type { EmailEnv } from "./env";

export type SendCode = (
  email: string,
  code: string,
  purpose: "email-verification" | "forget-password",
) => Promise<void>;

type Deliver = (message: { to: string; subject: string; text: string }) => Promise<void>;
const resendReceipt = z.object({ id: z.string().trim().min(1) });

function resendDelivery(apiKey: string, from: string): Deliver {
  return async ({ to, subject, text }) => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "Kipivo-Next",
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    // Only a message ID confirms acceptance. Never surface the provider's response body.
    const receipt: unknown = response?.ok ? await response.json().catch(() => null) : null;
    if (!resendReceipt.safeParse(receipt).success) {
      throw new Error("Resend delivery failed");
    }
  };
}

function smtpDelivery({
  host,
  port,
  from,
  auth,
}: Extract<EmailEnv, { provider: "smtp" }>): Deliver {
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: true,
    auth,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 10000,
    socketTimeout: 20000,
  });
  return async (message) => {
    try {
      await transport.sendMail({ from, ...message });
    } catch {
      // SMTP replies may echo recipient details.
      throw new Error("SMTP delivery failed");
    }
  };
}

export function createMailer(config: EmailEnv): SendCode | undefined {
  if (config.provider === "disabled") return;
  const deliver =
    config.provider === "resend"
      ? resendDelivery(config.apiKey, config.from)
      : smtpDelivery(config);
  return async (email, code, purpose) => {
    const action = purpose === "forget-password" ? "重置密码" : "验证邮箱";
    await deliver({
      to: email,
      subject: "Kipivo · " + action,
      text:
        "你正在为 Kipivo 账号" +
        action +
        "。验证码为 " +
        code +
        "，5 分钟内有效。请勿转发。如果并非本人操作，请忽略这封邮件。",
    });
  };
}
