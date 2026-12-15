import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

export type DevCredentialStore = "sqlite" | "system";

export function readDevCredentialStore(
  path = resolve(import.meta.dirname, "../kipivo.dev.yaml"),
): DevCredentialStore {
  let config: unknown;
  try {
    config = parse(readFileSync(path, "utf8"), { maxAliasCount: 0 });
  } catch {
    // YAML parse errors can contain excerpts from the source.
    throw new Error("Cannot read kipivo.dev.yaml. Check the file and its YAML syntax.");
  }
  if (
    config &&
    typeof config === "object" &&
    Object.keys(config).length === 1 &&
    "credentialStore" in config &&
    (config.credentialStore === "sqlite" || config.credentialStore === "system")
  ) {
    return config.credentialStore;
  }
  throw new Error("kipivo.dev.yaml must contain only credentialStore set to sqlite or system.");
}
