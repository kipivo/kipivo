import { sha } from "@kipivo/protocol";
import { reviewRestoreResult } from "../generated/messages.js";
import type { Locale } from "./runtime";

export function describeCheckpointRestore(content: string, locale: Locale) {
  try {
    const result = JSON.parse(content);
    if (typeof result?.branch === "string" && sha.safeParse(result.sha).success)
      return reviewRestoreResult({ branch: result.branch, sha: result.sha }, { locale });
  } catch {
    // Older or incomplete messages remain readable.
  }
  return content;
}
