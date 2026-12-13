import type { LocalAdminContext } from "./host-admin.js";
import { formatOutput, hasFlag, parseFlag, parseIntFlag } from "../cli-args.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../uds-client.js";
import { getCliAuthStatus, runCliAuthLogin, runCliAuthLogout } from "./auth.js";
import { deleteLocalSecret, listLocalSecretKeys, setLocalSecret } from "./local-tools.js";
export async function handleAuth({
  rest,
  stateDir,
  deviceId,
  ndjson,
  io,
}: LocalAdminContext): Promise<boolean> {
  const sub = rest[0];
  if (sub === "login") {
    const webOrigin = parseFlag(rest, "--web-origin");
    const apiUrl = parseFlag(rest, "--api-url");
    const timeoutMs = parseIntFlag(rest, "--timeout-ms");
    const noBrowser = hasFlag(rest, "--no-browser");
    const result = await runCliAuthLogin({
      ...(stateDir ? { stateDir } : {}),
      ...(webOrigin ? { webOrigin } : {}),
      ...(apiUrl ? { apiUrl } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      deviceId,
      noBrowser,
      ...(io.authHooks ? { hooks: io.authHooks } : {}),
      onAuthorizeUrl(url) {
        if (!ndjson) {
          io.stderr(`Authorize Kipivo CLI in your browser: ${url}`);
        }
      },
    });
    io.stdout(formatOutput(result, ndjson));
    return true;
  }
  if (sub === "status") {
    io.stdout(formatOutput(getCliAuthStatus(stateDir), ndjson));
    return true;
  }
  if (sub === "logout") {
    try {
      const client = createLocalUdsClient(readDaemonDiscovery(stateDir));
      await client.botPlans.session({ source: "cli", expiresAt: null });
    } catch {
      // The daemon may be offline. The scheduler also requires an unexpired auth file.
    }
    const result = await runCliAuthLogout({
      ...(stateDir ? { stateDir } : {}),
      ...(io.authHooks?.fetchImpl ? { fetchImpl: io.authHooks.fetchImpl } : {}),
    });
    io.stdout(formatOutput(result, ndjson));
    return true;
  }
  throw new Error(
    "Usage: kipivo auth <login|status|logout> [--web-origin <url>] [--api-url <url>]",
  );
}
export async function handleSecrets({
  rest,
  stateDir,
  ndjson,
  io,
}: LocalAdminContext): Promise<boolean> {
  const sub = rest[0];
  if (sub === "list") {
    io.stdout(formatOutput({ keys: listLocalSecretKeys(stateDir) }, ndjson));
    return true;
  }
  if (sub === "set") {
    const key = parseFlag(rest, "--key") ?? rest[1];
    const value = parseFlag(rest, "--value") ?? rest[2];
    if (!key || value === undefined) {
      throw new Error("Usage: kipivo secrets set --key <name> --value <secret>");
    }
    io.stdout(formatOutput(setLocalSecret(key, value, stateDir), ndjson));
    return true;
  }
  if (sub === "delete") {
    const key = parseFlag(rest, "--key") ?? rest[1];
    if (!key) {
      throw new Error("Usage: kipivo secrets delete --key <name>");
    }
    io.stdout(formatOutput(deleteLocalSecret(key, stateDir), ndjson));
    return true;
  }
  throw new Error("Usage: kipivo secrets <set|list|delete> ...");
}
