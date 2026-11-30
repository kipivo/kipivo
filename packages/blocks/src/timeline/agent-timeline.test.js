import { LocaleProvider } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HostProvider } from "../host";
import { AgentTimeline } from "./agent-timeline";

function render(events, summary) {
  return renderToStaticMarkup(
    createElement(
      LocaleProvider,
      { initialLocale: "en" },
      createElement(HostProvider, {
        capabilities: { copyText() {} },
        children: createElement(AgentTimeline, {
          run: {
            id: "01997b37-589e-76a9-80db-71c8171a6690",
            status: "completed",
            headSha: "abcdef0000000000000000000000000000000000",
            startedAt: "2026-11-30T00:00:00.000Z",
            finishedAt: "2026-11-30T00:00:02.000Z",
            summary,
          },
          events,
        }),
      }),
    ),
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
