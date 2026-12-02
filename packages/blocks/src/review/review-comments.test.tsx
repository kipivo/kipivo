import { LocaleProvider } from "@kipivo/i18n";
import { parseUnifiedDiff } from "@kipivo/protocol";
import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SplitLines, UnifiedLines } from "./diff-lines";
import { ReviewCommentList, selectLine } from "./review-comments";

function english(node: ReactNode) {
  return renderToStaticMarkup(<LocaleProvider initialLocale="en">{node}</LocaleProvider>);
}

test("both diff modes offer comment actions on the corresponding old and new lines", () => {
  const [file] = parseUnifiedDiff(`--- a/old.txt
+++ b/new.txt
@@ -1,2 +3,2 @@
-before
+after
 same`);
  expect(file).toBeDefined();
  if (!file) return;
  for (const Component of [SplitLines, UnifiedLines]) {
    const props = { lines: file.lines, oldPath: file.oldPath, newPath: file.newPath };
    const snapshot = english(<Component {...props} onSelectLine={() => {}} />);
    expect(snapshot.match(/aria-label="Add line comment/g)).toHaveLength(4);
    expect(snapshot).toContain(">1</button>");
    expect(snapshot).toContain(">3</button>");
    expect(english(<Component {...props} />)).not.toContain("<button");
  }
});

test("shift extending a line range stays on the selected path and side", () => {
  const line = { filePath: "foo.txt", side: "new" as const, line: 6 };
  const initial = selectLine(line, false);
  expect(selectLine({ ...line, line: 2 }, true, initial)).toEqual({
    filePath: "foo.txt",
    side: "new",
    lineStart: 2,
    lineEnd: 6,
  });
  expect(selectLine({ ...line, side: "old", line: 2 }, true, initial)).toEqual({
    filePath: "foo.txt",
    side: "old",
    lineStart: 2,
    lineEnd: 2,
  });
});

test("drafts have edit and delete controls and submitted comments are read-only", () => {
  const comment = {
    filePath: "answer.txt",
    side: "new" as const,
    lineStart: 1,
    lineEnd: 9,
    body: "Please fix <script> here.",
  };
  const html = english(
    <ReviewCommentList
      drafts={[{ ...comment, key: 0 }]}
      history={[
        {
          ...comment,
          id: "01997b37-589e-76a9-80db-71c8171a6692",
          runId: "01997b37-589e-76a9-80db-71c8171a6690",
          authorUserId: null,
          createdAt: "2026-11-30T00:00:00.000Z",
        },
      ]}
      onEdit={() => {}}
      onDelete={() => {}}
    />,
  );
  expect(html).toContain("Draft comments");
  expect(html).toContain("Review comments");
  expect(html.match(/Edit comment/g)).toHaveLength(1);
  expect(html.match(/Delete comment/g)).toHaveLength(1);
  expect(html.match(/answer.txt:1–9/g)).toHaveLength(2);
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
});
