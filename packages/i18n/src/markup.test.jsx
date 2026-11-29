import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { renderMarkup, stripMarkup } from "./markup";

test("renders nested and self-closing tags and retains the contents of unknown tags", () => {
  const text = "Read <link>the <strong>guide</strong></link><break/> <unknown>today</unknown>.";
  const markup = renderMarkup(text, {
    link: (children) => <a href="/guide">{children}</a>,
    strong: (children) => <strong>{children}</strong>,
    break: () => <br />,
  });
  expect(renderToStaticMarkup(markup)).toBe(
    'Read <a href="/guide">the <strong>guide</strong></a><br/> today.',
  );
  expect(stripMarkup(text)).toBe("Read the guide today.");
  expect(stripMarkup("Keep <unclosed>this")).toBe("Keep <unclosed>this");
  expect(renderToStaticMarkup(renderMarkup("<unknown><img src=x></unknown>", {}))).toBe(
    "&lt;img src=x&gt;",
  );
});
