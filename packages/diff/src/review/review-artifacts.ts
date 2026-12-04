export { parseChecks } from "@kipivo/protocol";

const tone = {
  meta: "bg-muted text-muted",
  hunk: "bg-accent text-accent",
  addition: "bg-success-soft text-success",
  deletion: "bg-destructive/10 text-destructive",
  context: "text-foreground",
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
