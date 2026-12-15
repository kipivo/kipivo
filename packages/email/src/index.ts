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

// Provider messages, addresses and OTPs never enter the diagnostic object.
class DeliveryFailure extends Error {
  constructor(
    readonly provider: "SMTP" | "Resend",
    readonly reason: string,
    readonly status?: number,
  ) {
    super(provider + " delivery failed");
  }
}

export function deliveryDiagnostic(error: unknown) {
  if (!(error instanceof DeliveryFailure)) return { reason: "unknown" };
  return { provider: error.provider, reason: error.reason, status: error.status };
}

function smtpFailure(error: unknown) {
  const { code, responseCode } =
    error && typeof error === "object" ? (error as { code?: unknown; responseCode?: unknown }) : {};
  const allowed = [
    "EAUTH",
    "ECONNECTION",
    "ETIMEDOUT",
    "EENVELOPE",
    "ETLS",
    "EDNS",
    "ESOCKET",
    "EMESSAGE",
    "ECONNREFUSED",
  ];
  const reason = typeof code === "string" && allowed.includes(code) ? code : "smtp";
  const status =
    typeof responseCode === "number" &&
    Number.isInteger(responseCode) &&
    responseCode >= 400 &&
    responseCode <= 599
      ? responseCode
      : undefined;
  return new DeliveryFailure("SMTP", reason, status);
}

function resendDelivery(apiKey: string, from: string): Deliver {
  return async ({ to, subject, text }) => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "Kipivo",
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    // Only a message ID confirms acceptance. Never surface the provider's response body.
    const receipt: unknown = response?.ok ? await response.json().catch(() => null) : null;
    if (!resendReceipt.safeParse(receipt).success) {
      throw new DeliveryFailure(
        "Resend",
        !response ? "network" : response.ok ? "receipt" : "http",
        response?.status,
      );
    }
  };
}

function smtpDelivery({
  host,
  port,
  from,
  auth,
  requireTLS,
}: Extract<EmailEnv, { provider: "smtp" }>): Deliver {
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS,
    auth,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 10000,
    socketTimeout: 20000,
  });
  return async (message) => {
    try {
      await transport.sendMail({ from, ...message });
    } catch (error) {
      throw smtpFailure(error);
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
