import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { issueEvent, issueMarker, type IssueEvent, type IssueSettings } from "../issues/events";

export type WebhookProvider = "github" | "sentry" | "generic" | "linear" | "jira";
const object = z.record(z.string(), z.unknown());
const deliveryPattern = /^[A-Za-z0-9_.:-]{1,191}$/;

export function verifyWebhook(
  provider: WebhookProvider,
  headers: Headers,
  raw: Uint8Array,
  secret: string,
) {
  const signatureName = {
    github: "x-hub-signature-256",
    sentry: "sentry-hook-signature",
    generic: "x-kipivo-signature-256",
    linear: "linear-signature",
    jira: "x-hub-signature",
  }[provider];
  const supplied = headers.get(signatureName) ?? "";
  const hex =
    provider === "sentry" || provider === "linear"
      ? supplied
      : supplied.startsWith("sha256=")
        ? supplied.slice(7)
        : "";
  const deliveryHeader = {
    github: "x-github-delivery",
    linear: "linear-delivery",
    jira: "x-atlassian-webhook-identifier",
    sentry: "x-kipivo-delivery",
    generic: "x-kipivo-delivery",
  }[provider];
  const delivery = headers.get(deliveryHeader);
  const signature = /^[0-9a-fA-F]{64}$/.test(hex) ? Buffer.from(hex, "hex") : Buffer.alloc(32);
  const hmac = createHmac("sha256", secret);
  if (provider === "generic") hmac.update(delivery ?? "").update(".");
  const matches = timingSafeEqual(hmac.update(raw).digest(), signature);
  if (!matches || hex.length !== 64) return;
  if (
    (provider === "github" || provider === "generic" || provider === "linear") &&
    (!delivery || !deliveryPattern.test(delivery))
  )
    return;
  if (provider === "jira" && delivery && !deliveryPattern.test(delivery)) return;
  if (provider === "linear") {
    try {
      const { webhookTimestamp } = JSON.parse(new TextDecoder().decode(raw));
      if (typeof webhookTimestamp !== "number" || Math.abs(Date.now() - webhookTimestamp) > 60_000)
        return;
    } catch {
      return;
    }
  }
  const digest = createHash("sha256").update(raw).digest("hex");
  return {
    deliveryId: provider === "sentry" ? digest : (delivery ?? digest),
    bodyDigest: provider === "generic" ? null : digest,
  };
}

function record(value: unknown) {
  return object.safeParse(value).data ?? {};
}
function excerpt(value: unknown, limit: number) {
  return typeof value === "string" ? value.replaceAll("\0", "").slice(0, limit) : "";
}
function publicUrl(value: unknown) {
  try {
    if (typeof value !== "string" || value.length > 1_000) return "";
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.origin + url.pathname
      : "";
  } catch {
    return "";
  }
}

export interface WebhookEvent {
  event: string;
  title: string;
  url: string;
  details: string;
  issue?: IssueEvent;
}

export function webhookEvent(
  provider: WebhookProvider,
  headers: Headers,
  raw: Uint8Array,
  issues?: IssueSettings | null,
): WebhookEvent | undefined {
  let payload: Record<string, unknown>;
  try {
    const decoded = object.safeParse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
    );
    if (!decoded.success) return;
    payload = decoded.data;
  } catch {
    return;
  }
  if (provider === "linear" || provider === "jira")
    return issues ? issueEvent(provider, headers, payload, issues) : undefined;
  if (provider === "github") {
    if (issues && headers.get("x-github-event") === "issues")
      return issueEvent(provider, headers, payload, issues);
    const event = headers.get("x-github-event");
    const comment = record(payload.comment);
    const issue = record(payload.issue);
    const message = excerpt(comment.body, 8_000);
    if (
      event !== "issue_comment" ||
      payload.action !== "created" ||
      message.includes(issueMarker) ||
      !/(^|[^A-Za-z0-9_-])@kipivo(?![A-Za-z0-9_-])/i.test(message)
    )
      return;
    return {
      event,
      title: excerpt(issue.title, 240),
      url: publicUrl(comment.html_url ?? issue.html_url),
      details: message,
    };
  }
  if (provider === "sentry") {
    const data = record(payload.data);
    const issue = record(data.issue);
    const eventData = record(data.event ?? data.error);
    const exception = record(eventData.exception);
    const exceptions = Array.isArray(exception.values) ? exception.values.slice(-2) : [];
    const frames = exceptions.flatMap((item) => {
      const stack = record(record(item).stacktrace);
      return Array.isArray(stack.frames)
        ? stack.frames.slice(-20).map((entry) => {
            const frame = record(entry);
            return [
              excerpt(frame.filename, 180),
              excerpt(frame.function, 100),
              typeof frame.lineno === "number" ? frame.lineno : "",
            ].join(":");
          })
        : [];
    });
    const title = excerpt(eventData.title ?? issue.title ?? eventData.message, 240);
    if (!title && frames.length === 0) return;
    return {
      event: excerpt(payload.action, 80) || "sentry.issue",
      title,
      url: publicUrl(issue.webUrl ?? issue.url ?? eventData.webUrl ?? eventData.url),
      details: frames.join("\n").slice(0, 8_000),
    };
  }
  const event = excerpt(payload.event, 80);
  if (!event || !/^[A-Za-z0-9_.:-]+$/.test(event)) return;
  return {
    event,
    title: excerpt(payload.title, 240),
    url: publicUrl(payload.url),
    details: excerpt(payload.message ?? payload.details, 8_000),
  };
}
