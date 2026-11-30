import { LocaleProvider } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HostProvider } from "../host";
import { DiffReviewPane } from "./diff-review-pane";

const id = "01997b37-589e-76a9-80db-71c8171a6690";
const headSha = "abcdef0000000000000000000000000000000000";

function render(overrides = {}, content = "") {
  return renderToStaticMarkup(
    createElement(
      LocaleProvider,
      { initialLocale: "en" },
      createElement(HostProvider, {
        capabilities: { copyText() {} },
        children: createElement(DiffReviewPane, {
          run: { id, headSha, status: "completed", ...overrides },
          artifacts: [
            { kind: "diff", content, truncated: false },
            { kind: "checks", content: '[{"name":"lint","status":"failed"}]', truncated: false },
          ],
          onApprove() {},
          onReject() {},
          onFollowUp() {},
          onRestoreCheckpoint() {},
        }),
      }),
    ),
  );
}

test("shows the final answer and follow-up for completion without changes", () => {
  const html = render({ summary: "The **answer** is ready." });
  expect(html).toContain("Completed with no code changes");
  expect(html).toContain("<strong>answer</strong>");
  expect(html).toContain("Continue with feedback");
  expect(html).toContain("lint");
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
