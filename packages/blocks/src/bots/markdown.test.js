import { LocaleProvider } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HostProvider } from "../host";
import { BotMarkdown } from "./markdown";

function render(content) {
  return renderToStaticMarkup(
    createElement(
      LocaleProvider,
      { initialLocale: "en" },
      createElement(HostProvider, {
        capabilities: { copyText() {} },
        children: createElement(BotMarkdown, { content }),
      }),
    ),
  );
}

test("renders GFM tables, interactive fenced code, and a partially streamed fence", () => {
  const html = render(`# Result

| File | Status |
| --- | --- |
| \`main.ts\` | ready |

> Changes

1. Build

\`\`\`ts
const done = true;
`);
  expect(html).toContain("<h1");
  expect(html).toContain("<table");
  expect(html).toContain('scope="col"');
  expect(html).toContain("<blockquote");
  expect(html).toContain("<ol");
  expect(html).toContain('class="language-ts"');
  expect(html).toContain("const done = true;");
  expect(html).toContain("Copy code");
});

test("only emits links with allowed protocols and renders untrusted HTML as text", () => {
  const html =
    render(`[Safe](https://example.com) [HTTP](http://example.com) [Mail](mailto:hello@example.com)
[Unsafe](jAvAsCrIpT&#58;alert%281%29) [Data](data:text/html,unsafe) [VB](vbscript:evil) [Relative](//example.com)

<script>alert(1)</script>

<img src=x onerror="alert(1)">

![external image](https://example.com/image.png)`);
  expect(html.match(/href=/g)).toHaveLength(3);
  expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(3);
  expect(html).toContain('href="https://example.com/"');
  expect(html).toContain('href="mailto:hello@example.com"');
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&lt;img");
  expect(html).not.toMatch(/<(script|img)\b/i);
  expect(html).not.toMatch(/href="(?:javascript|data|vbscript):/i);
  expect(html).not.toContain("image.png");
});
