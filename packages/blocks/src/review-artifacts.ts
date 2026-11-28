export { parseChecks } from "@kipivo/protocol";

const tone = {
  meta: "bg-raised text-muted",
  hunk: "bg-accent-soft text-accent",
  addition: "bg-positive-soft text-positive",
  deletion: "bg-danger-soft text-danger",
  context: "text-ink",
} as const;

/** Classifies unified diff lines without modifying their text. */
export function diffLineStyle(line: string) {
  if (line.startsWith("@@")) return tone.hunk;
  if (
    line.startsWith("diff --git ") ||
    line.startsWith("index ") ||
    /^[-+]{3} (?:[ab]\/|\/dev\/null|")/.test(line)
  )
    return tone.meta;
  if (line.startsWith("+")) return tone.addition;
  if (line.startsWith("-")) return tone.deletion;
  return tone.context;
}
