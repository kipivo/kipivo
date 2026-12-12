import type { HarnessToolRequest, HarnessToolResponse } from "../ports/index.js";
import { redactSecrets } from "../policy/index.js";

export interface FilePreview {
  digest: string;
  diff: string;
}

export function fileBeforeImage(response: HarnessToolResponse): string | null | undefined {
  try {
    const result = JSON.parse(response.outputJson);
    if (response.ok && typeof result.content === "string") return result.content;
    if (!response.ok && result.error === "FILE_NOT_FOUND") return null;
  } catch {
    /* An incomplete or malformed read must not authorize an overwrite. */
  }
  return undefined;
}

// The Runner edits the first exact match. Keep all changed lines and a small context window.
// Decline oversized previews instead of silently omitting part of an approved change.
export function previewFile(
  request: HarnessToolRequest,
  before: string | null,
): string | undefined {
  const { path, content, target, replacement } = request.arguments;
  if (typeof path !== "string" || path !== request.targetPath || /[\0\r\n]/.test(path)) return;
  let after: string;
  if (request.toolName === "write" && typeof content === "string") after = content;
  else if (
    request.toolName === "edit" &&
    before !== null &&
    typeof target === "string" &&
    typeof replacement === "string"
  ) {
    const index = before.indexOf(target);
    if (index === -1) return;
    after = before.slice(0, index) + replacement + before.slice(index + target.length);
  } else return;
  const left = before === null ? [] : before.split("\n");
  const right = after.split("\n");
  let start = 0,
    end = 0;
  while (start < Math.min(left.length, right.length) && left[start] === right[start]) start++;
  while (
    end < Math.min(left.length, right.length) - start &&
    left[left.length - 1 - end] === right[right.length - 1 - end]
  )
    end++;
  if (left.length + right.length - 2 * (start + end) > 1500) return;
  const from = Math.max(0, start - 2);
  const tail = Math.max(0, end - 2);
  const diff = [
    "--- " + (before === null ? "/dev/null" : "a/" + path),
    "+++ b/" + path,
    `@@ -${left.length ? from + 1 : 0},${left.length - from - tail} +${from + 1},${right.length - from - tail} @@`,
    ...left.slice(from, start).map((v) => " " + v),
    ...left.slice(start, left.length - end).map((v) => "-" + v),
    ...right.slice(start, right.length - end).map((v) => "+" + v),
    ...left.slice(left.length - end, left.length - tail).map((v) => " " + v),
  ].join("\n");
  if (diff.length > 64000) return;
  return redactSecrets(diff);
}
