import { LocaleProvider } from "@kipivo/i18n";
import type { RpcOutput } from "@kipivo/protocol";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RenderHostProvider } from "../render-host";
import { AgentTimeline } from "./agent-timeline";

type Run = RpcOutput["runs"]["get"];
type RunEvent = RpcOutput["listEvents"][number];

const baseRun: Run = {
  id: "01997b37-589e-76a9-80db-71c8171a6690",
  taskId: "01997b37-589e-76a9-80db-71c8171a6691",
  parentRunId: null,
  runnerId: null,
  executor: "mock",
  model: null,
  branch: null,
  baseSha: null,
  headSha: "abcdef0000000000000000000000000000000000",
  mergedSha: null,
  status: "completed",
  feedback: null,
  summary: null,
  errorCode: null,
  createdAt: "2026-11-30T00:00:00.000Z",
  startedAt: "2026-11-30T00:00:00.000Z",
  finishedAt: "2026-11-30T00:00:02.000Z",
};

function render(events: readonly RunEvent[], summary: string | null = null) {
  return renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <RenderHostProvider copyText={() => {}}>
        <AgentTimeline run={{ ...baseRun, summary }} events={events} />
      </RenderHostProvider>
    </LocaleProvider>,
  );
}

test("renders the final Agent message as safe Markdown and suppresses the repeated completion summary", () => {
  const summary = "Unique **result**.";
  const agent = `${summary}\n\n\`\`\`ts\nconst result = 1;\n\`\`\`\n\n[Unsafe](javascript:danger)\n\n<script>unsafe</script>`;
  const html = render(
    [
      { seq: 1, kind: "agent.message", payload: { text: agent.slice(0, 8) } },
      { seq: 2, kind: "agent.message", payload: { text: agent.slice(8) } },
      { seq: 3, kind: "executor.completed", payload: { summary: " Unique  **result**. " } },
    ],
    summary,
  );
  expect(html.match(/Unique/g)).toHaveLength(1);
  expect(html).toContain("<strong>result</strong>");
  expect(html).toContain('class="language-ts"');
  expect(html).toContain("Copy code");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain('href="javascript:');
  expect(html).toContain('dateTime="PT2S"');
  expect(html).toContain("abcdef000000");
});

test("keeps a distinct completion summary as safe Markdown", () => {
  const html = render([
    { seq: 1, kind: "agent.message", payload: { text: "Working." } },
    {
      seq: 2,
      kind: "executor.completed",
      payload: { summary: "**Ready** [review](https://example.com)" },
    },
  ]);
  expect(html).toContain("Working.");
  expect(html).toContain("<strong>Ready</strong>");
  expect(html).toContain('href="https://example.com/"');
});

test("groups four or more consecutive completed tool calls while keeping failures visible", () => {
  const completedTool = (seq: number, title: string): RunEvent => ({
    seq,
    kind: "tool.completed",
    payload: { toolCallId: `call-${seq}`, title, status: "completed" },
  });
  const html = render([
    completedTool(1, "Read a.ts"),
    completedTool(2, "Read b.ts"),
    completedTool(3, "Read c.ts"),
    completedTool(4, "Read d.ts"),
    {
      seq: 5,
      kind: "tool.completed",
      payload: { toolCallId: "call-5", title: "Run tests", status: "failed" },
    },
  ]);
  expect(html).toContain("4 tool steps");
  expect(html).toContain("Read a.ts");
  expect(html).toContain("Run tests");
  expect(html.indexOf("Read d.ts")).toBeLessThan(html.indexOf("</details>"));
  expect(html.indexOf("Run tests")).toBeGreaterThan(html.indexOf("</details>"));
});

test("collapses a long final Agent message when requested alongside the review summary", () => {
  const longMessage = [
    "Layer breakdown summary",
    "",
    "| Layer | Role |",
    "| --- | --- |",
    "| apps/api | HTTP & oRPC |",
    "| packages/db | Drizzle schema |",
    "| packages/blocks | Shared console views |",
  ].join("\n");
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <RenderHostProvider copyText={() => {}}>
        <AgentTimeline
          run={{ ...baseRun, summary: longMessage }}
          events={[{ seq: 1, kind: "agent.message", payload: { text: longMessage } }]}
          collapseFinalMessage
        />
      </RenderHostProvider>
    </LocaleProvider>,
  );
  expect(html).toContain("<details");
  expect(html).toContain("Show full output");
  expect(html).toContain("Layer breakdown summary");
});
