import type { BotEventSchedule } from "@kipivo/protocol/domain";
import { z } from "zod";
import { readBotResponse } from "../shared/http-response.js";

type Github = Extract<BotEventSchedule, { repository: string }>;
const number = z.number().int().positive();
const issue = z.object({ number, pull_request: z.object({}).optional() });
const run = z.object({
  id: number,
  conclusion: z.literal("failure"),
  updated_at: z.string().datetime(),
});
const cursor = (n: number) => String(n).padStart(16, "0");

// Poll only the explicitly approved public repository. Never read a local remote URL,
// Git config, credentials, issue bodies, arbitrary URLs or workflow output.
export async function githubObservation(
  schedule: Github,
  previous: string | undefined,
  request: typeof fetch = fetch,
) {
  const { repository, event } = schedule;
  const ci = event === "github_ci_failed";
  const query = ci
    ? "actions/runs?status=failure&per_page=50"
    : "issues?state=all&sort=created&direction=desc&per_page=50";
  const res = await request(`https://api.github.com/repos/${repository}/${query}`, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(12_000),
    headers: { Accept: "application/vnd.github+json", "user-agent": "Kipivo-Bot" },
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new Error("GITHUB_UNAVAILABLE");
  }
  const payload = JSON.parse(await readBotResponse(res, 4 * 1024 * 1024));
  const candidates = ci
    ? z
        .object({ workflow_runs: z.array(run).max(50) })
        .parse(payload)
        .workflow_runs.map((row) => ({
          number: row.id,
          key: cursor(Date.parse(row.updated_at)) + cursor(row.id),
        }))
    : z
        .array(issue)
        .max(50)
        .parse(payload)
        .filter((row) => !!row.pull_request === (event === "github_pr"))
        .map((row) => ({ number: row.number, key: cursor(row.number) }));
  const latest = candidates.sort((a, b) => b.key.localeCompare(a.key))[0];
  if (!latest || (previous && previous >= latest.key)) return { cursor: previous ?? "0" };
  return { cursor: latest.key, trigger: { repository, event, number: latest.number } };
}
