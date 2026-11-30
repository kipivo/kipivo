import type { z } from "zod";
import type { issueProvider, issueSettings } from "@kipivo/protocol";

export type IssueProvider = z.infer<typeof issueProvider>;
export type IssueSettings = z.infer<typeof issueSettings>;
export type IssueEvent = { provider: IssueProvider; externalId: string; status: string };
export const issueMarker = "kipivo-run:";

const issueRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const issueId = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : "";
const bounded = (value: unknown, max: number) =>
  typeof value === "string" ? value.replaceAll("\0", "").slice(0, max) : "";
const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function trackerEndpoint(provider: IssueProvider, settings: IssueSettings) {
  if (provider === "github") {
    if (
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(settings.target) ||
      settings.target.split("/").some((part) => part === "." || part === "..") ||
      settings.site ||
      (settings.transition && settings.transition !== "closed")
    )
      return;
    return new URL("https://api.github.com");
  }
  if (provider === "linear") {
    if (
      !issueId(settings.target) ||
      settings.site ||
      (settings.transition && !issueId(settings.transition))
    )
      return;
    return new URL("https://api.linear.app");
  }
  if (
    !/^[A-Z][A-Z0-9_]{0,29}$/.test(settings.target) ||
    (settings.transition && !/^\d+$/.test(settings.transition))
  )
    return;
  const site = settings.site && URL.parse(settings.site);
  if (
    site &&
    site.protocol === "https:" &&
    !site.username &&
    !site.password &&
    !site.port &&
    !site.search &&
    !site.hash &&
    site.pathname === "/" &&
    /^[a-z0-9-]+\.atlassian\.net$/.test(site.hostname)
  )
    return site;
}

export function issueEvent(
  provider: IssueProvider,
  headers: Headers,
  payload: Record<string, unknown>,
  settings: IssueSettings,
) {
  let externalId: string;
  let status: string;
  let title: unknown;
  let details: unknown;
  let url: string;
  const endpoint = trackerEndpoint(provider, settings);
  if (!endpoint) return;
  if (provider === "github") {
    const issue = issueRecord(payload.issue);
    const repository = issueRecord(payload.repository);
    const event = headers.get("x-github-event");
    const selected =
      (event === "issues" &&
        payload.action === "labeled" &&
        issueRecord(payload.label).name === settings.label) ||
      (event === "issues" &&
        payload.action === "opened" &&
        items(issue.labels).some((label) => issueRecord(label).name === settings.label));
    if (!selected || issue.pull_request || repository.full_name !== settings.target) return;
    externalId =
      typeof issue.number === "number" && Number.isSafeInteger(issue.number) && issue.number > 0
        ? String(issue.number)
        : "";
    status = issue.state === "open" || issue.state === "closed" ? issue.state : "";
    title = issue.title;
    details = issue.body;
    url = `https://github.com/${settings.target}/issues/${externalId}`;
  } else if (provider === "linear") {
    const data = issueRecord(payload.data);
    const previous = issueRecord(payload.updatedFrom);
    if (
      payload.type !== "Issue" ||
      data.teamId !== settings.target ||
      !items(data.labelIds).includes(settings.label)
    )
      return;
    if (
      payload.action !== "create" &&
      (payload.action !== "update" ||
        !Array.isArray(previous.labelIds) ||
        previous.labelIds.includes(settings.label))
    )
      return;
    externalId = issueId(data.id);
    status = issueId(data.stateId);
    title = data.title;
    details = data.description;
    url = `https://linear.app/issue/${issueId(data.identifier) || externalId}`;
  } else {
    const issue = issueRecord(payload.issue);
    const fields = issueRecord(issue.fields);
    if (
      issueRecord(fields.project).key !== settings.target ||
      !items(fields.labels).includes(settings.label)
    )
      return;
    if (
      payload.webhookEvent !== "jira:issue_created" &&
      (payload.webhookEvent !== "jira:issue_updated" ||
        !items(issueRecord(payload.changelog).items).some(
          (item) => issueRecord(item).field === "labels",
        ))
    )
      return;
    externalId = issueId(issue.key);
    if (!externalId.startsWith(settings.target + "-")) return;
    status = issueId(issueRecord(fields.status).id);
    title = fields.summary;
    details = fields.description;
    url = new URL(`/browse/${externalId}`, endpoint).href;
  }
  if (!externalId || !status) return;
  return {
    event: `${provider}.issue_labeled`,
    title: bounded(title, 240),
    details: bounded(details, 8_000),
    url,
    issue: { provider, externalId, status } satisfies IssueEvent,
  };
}
