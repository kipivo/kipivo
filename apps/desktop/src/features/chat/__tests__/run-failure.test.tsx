import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { RunFailure, unresolvedAttempts } from "../run-failure";
import type { Message, RunSummary } from "../types";

const attempt: RunSummary = {
  id: "r",
  conversationId: "c",
  inputMessageId: "question",
  providerId: "provider",
  modelId: "model",
  status: "failed",
  errorCode: "PROVIDER_UNAVAILABLE",
  createdAt: "2026-12-17T00:01:00Z",
  lastSeq: 3,
};

test("a later answer clears old failures while a failed regeneration stays actionable", () => {
  const answer: Message = {
    id: "answer",
    conversationId: "c",
    role: "assistant",
    position: 2,
    producingRunId: "success",
    completionState: "complete",
    parts: [],
    createdAt: "2026-12-17T00:02:00Z",
  };
  const later = { ...attempt, id: "later", createdAt: "2026-12-17T00:03:00Z" };
  expect(unresolvedAttempts([attempt], answer)).toEqual([]);
  expect(unresolvedAttempts([attempt, later], answer)).toEqual([later]);
  expect(unresolvedAttempts([attempt], { ...answer, role: "user" })).toEqual([attempt]);
});

test("token usage alone cannot turn a connection failure into an output-limit notice", () => {
  const retry = vi.fn();
  const props = { count: 1, usage: "Token 662 入 / 4096 出", busy: false, retry };
  const outage = renderToStaticMarkup(<RunFailure {...props} run={attempt} />);
  expect(outage).toContain("模型服务暂时不可用");
  expect(outage).not.toContain("输出上限");
  const limited = renderToStaticMarkup(
    <RunFailure {...props} run={{ ...attempt, errorCode: "OUTPUT_LIMIT" }} />,
  );
  expect(limited).toContain("已达输出上限");
  expect(limited).not.toContain("OUTPUT_LIMIT");
  const automatic = renderToStaticMarkup(
    <RunFailure {...props} run={{ ...attempt, errorCode: "OUTPUT_LIMIT" }} limit={0} />,
  );
  expect(automatic).toContain("已达模型服务输出上限");
  expect(automatic).not.toContain("0 Token 输出上限");
  expect(automatic).not.toContain("4096 Token 输出上限");
  expect(retry).not.toHaveBeenCalled();
});
