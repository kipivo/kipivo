import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown, StreamingMarkdown } from "@voidmix/ui/integrations/markdown";
import { replyMarkdown } from "../src/features/bot/bot-markdown.ts";

function render(text) {
  const reply = renderToStaticMarkup(createElement(Markdown, replyMarkdown, text));
  const partial = renderToStaticMarkup(createElement(StreamingMarkdown, replyMarkdown, text));
  assert.equal(partial, reply);
  return reply;
}

test("reply formatting handles Chinese emphasis, code, lists and scrollable GFM tables", () => {
  const html = render(
    "**知伴**：理由\n\n- A\n- B\n\n~~~ts\nconst a = 3 < 5;\n~~~\n\n|a|b|\n|--|--|\n|1|2|",
  );
  assert.match(html, /<strong>知伴<\/strong>/);
  assert.match(html, /<li>A<\/li>/);
  assert.match(html, /<pre><code[^>]*>const a = 3 &lt; 5;/);
  assert.match(html, /class="bot-table"><table>/);
});

test("untrusted replies never produce active links, raw HTML, preload hints or remote images", () => {
  const html = render(
    '![preview](https://example.com/image)\n\n[page](https://example.com) [file](file:///local)\n\n<img src="https://example.com/image" onerror="alert()">\n\n<script>alert(1)</script>',
  );
  assert.doesNotMatch(html, /<(script|img|a|link)\b/i);
  assert.match(html, /preview/);
  assert.match(html, /page \(https:\/\/example.com\)/);
  assert.doesNotMatch(html, /file:\/\/\/local/);
});
