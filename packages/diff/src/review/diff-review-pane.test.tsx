import { LocaleProvider } from "@kipivo/i18n";
import type { RpcOutput } from "@kipivo/protocol";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RenderHostProvider } from "../render-host";
import { DiffReviewPane } from "./diff-review-pane";

type Run = RpcOutput["runs"]["get"];

const id = "01997b37-589e-76a9-80db-71c8171a6690";
const headSha = "abcdef0000000000000000000000000000000000";

const baseRun: Run = {
  id,
  taskId: "01997b37-589e-76a9-80db-71c8171a6691",
  parentRunId: null,
  runnerId: null,
  executor: "mock",
  model: null,
  branch: null,
  baseSha: null,
  headSha,
  mergedSha: null,
  status: "completed",
  feedback: null,
  summary: null,
  errorCode: null,
  createdAt: "2026-11-30T00:00:00.000Z",
  startedAt: "2026-11-30T00:00:00.000Z",
  finishedAt: "2026-11-30T00:00:02.000Z",
};

function render(overrides: Partial<Run> = {}, content = "") {
  return renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <RenderHostProvider copyText={() => {}}>
        <DiffReviewPane
          run={{ ...baseRun, ...overrides }}
          artifacts={[
            { kind: "diff", content, truncated: false },
            { kind: "checks", content: '[{"name":"lint","status":"failed"}]', truncated: false },
          ]}
          onApprove={() => {}}
          onReject={() => {}}
          onFollowUp={() => {}}
          onRestoreCheckpoint={() => {}}
        />
      </RenderHostProvider>
    </LocaleProvider>,
  );
}

test("shows the final answer and follow-up for completion without changes", () => {
  const html = render({
    summary:
      "The **answer** is ready.\n\n| Layer | Responsibility |\n| --- | --- |\n| api | routes |",
  });
  expect(html).toContain("Completed with no code changes");
  expect(html).toContain("<strong>answer</strong>");
  expect(html).toContain("Continue with feedback");
  expect(html).toContain("Copy message");
  expect(html).toContain("grid-cols-1");
  expect(html).toContain("lint");
  expect(html).not.toContain("Unified diff");
  expect(html).not.toContain("Approve and merge locally");
  expect(html).not.toContain("Keep local branch");
});

test("shows the retained branch, checkout copy, and isolated restore for keep-branch delivery", () => {
  const html = render({
    deliveryMode: "keep_branch",
    branch: `kipivo/${id}`,
    checkpointSha: headSha,
  });
  expect(html).toContain("Local branch kept");
  expect(html).toContain(`kipivo/${id}`);
  expect(html).toContain("Copy checkout command");
  expect(html).toContain("Continue from this branch");
  expect(html).toContain("Restore to isolated branch");
  expect(html).not.toContain("Approve and merge locally");
  expect(html).not.toContain("Keep local branch");
});

test("offers squash and keep-branch delivery on pending review", () => {
  const html = render({ status: "awaiting_review" }, "+change");
  expect(html).toContain("Approve and merge locally");
  expect(html).toContain("Keep local branch");
  expect(html).not.toContain("Continue with feedback");
});
