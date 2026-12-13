import os from "node:os";
import path from "node:path";
import type { CoreRpcClient } from "@kipivo/client";
import type { ClientKind } from "@kipivo/protocol/client";
import {
  formatOutput,
  hasFlag,
  parseFlag,
  type CliIo,
  type ConnectedCliContext,
} from "./cli-args.js";
import {
  activeUserDir,
  getCliAuthStatus,
  readStoredCliAuth,
  requireCliSession,
  validDesktopProfile,
} from "./commands/auth.js";
import { handleLocalAdminCommand } from "./commands/host-admin.js";
import { runDoctorCheck } from "./commands/local-tools.js";
import { handleProactiveOpsCommand } from "./commands/proactive-ops.js";
import { handleWorkspaceOpsCommand } from "./commands/workspace-ops.js";
import { stateDirectoryFromEnv } from "./env.js";
import { createLocalUdsClient, readDaemonDiscovery } from "./uds-client.js";

export type { CliIo } from "./cli-args.js";

export async function runCli(argv: readonly string[], io: CliIo): Promise<void> {
  const [command, ...rest] = argv;
  const base = path.resolve(
    parseFlag(rest, "--state-dir") ?? stateDirectoryFromEnv() ?? path.join(os.homedir(), ".kipivo"),
  );
  const local = !hasFlag(rest, "--host");
  if (
    local &&
    (!command || ["--help", "-h"].includes(command) || (command === "auth" && rest[0] === "login"))
  )
    return dispatchCli(argv, io, base);
  // The desktop starts only its selected sidecar. This does not select a CLI account.
  if (
    local &&
    command === "serve" &&
    process.env.KIPIVO_DESKTOP_PROFILE === path.basename(base) &&
    /^[a-f0-9]{64}$/.test(path.basename(base)) &&
    path.basename(path.dirname(base)) === "users"
  ) {
    if (!validDesktopProfile(base)) throw new Error("Desktop login required");
    delete process.env.KIPIVO_DESKTOP_PROFILE;
    return dispatchCli(argv, io, base);
  }
  const stateDir = activeUserDir(base);
  if (
    process.env.KIPIVO_HOST_PROFILE &&
    (!stateDir || path.basename(stateDir) !== process.env.KIPIVO_HOST_PROFILE)
  )
    throw new Error("Host account changed");
  if (local && command === "auth" && (rest[0] === "logout" || rest[0] === "status")) {
    if (stateDir) return dispatchCli(argv, io, stateDir);
    io.stdout(
      formatOutput(
        rest[0] === "status" ? { authenticated: false } : { ok: true, cleared: false },
        hasFlag(rest, "--json"),
      ),
    );
    return;
  }
  if (local && command === "doctor" && (!stateDir || !getCliAuthStatus(stateDir).authenticated)) {
    io.stdout(formatOutput(await runDoctorCheck(base, false), hasFlag(rest, "--json")));
    return;
  }
  if (!stateDir) throw new Error("Sign in online with kipivo auth login to continue.");
  const session = await requireCliSession(stateDir, io.authHooks?.fetchImpl);
  if (
    !(command === "host" && rest[0] === "publish") &&
    !(command === "events" && rest.includes("--follow")) &&
    !(command === "pty" && rest[0] === "attach")
  )
    return dispatchCli(argv, io, command === "daemon" ? base : stateDir);
  const controller = new AbortController();
  const poll = setInterval(() => {
    if (
      Date.now() >= Date.parse(session.expiresAt) ||
      activeUserDir(base) !== stateDir ||
      readStoredCliAuth(stateDir)?.accessToken !== session.accessToken
    )
      controller.abort();
  }, 1000);
  try {
    return await dispatchCli(
      argv,
      {
        ...io,
        signal: io.signal ? AbortSignal.any([controller.signal, io.signal]) : controller.signal,
      },
      stateDir,
    );
  } finally {
    clearInterval(poll);
  }
}

async function dispatchCli(argv: readonly string[], io: CliIo, stateDir: string) {
  const [command, ...rest] = argv;

  const ndjson = hasFlag(rest, "--json");
  const hostUrl = parseFlag(rest, "--host");
  const hostDeviceId = parseFlag(rest, "--host-id");
  const hostPublicKeyBase64 = parseFlag(rest, "--host-pubkey");
  if (
    hasFlag(rest, "--host") &&
    (!hostUrl || hostUrl.startsWith("--") || !hostDeviceId || !hostPublicKeyBase64)
  )
    throw new Error("--host requires a relay URL, --host-id and --host-pubkey");
  const relayToken = parseFlag(rest, "--relay-token");
  const deviceId = parseFlag(rest, "--device-id") ?? "host-local-cli";

  if (
    await handleLocalAdminCommand({
      command,
      rest,
      stateDir,
      deviceId,
      ...(relayToken ? { relayToken } : {}),
      ndjson,
      io,
    })
  ) {
    return;
  }

  const connection: {
    client: CoreRpcClient;
    clientKind: ClientKind;
    close?: () => Promise<void>;
  } = io.createClient
    ? await io.createClient({
        ...(stateDir ? { stateDir } : {}),
        ...(hostUrl ? { hostUrl } : {}),
        ...(hostPublicKeyBase64 ? { hostPublicKeyBase64 } : {}),
        ...(relayToken ? { relayToken } : {}),
        deviceId,
      })
    : hostUrl
      ? await (
          await import("./commands/bot-relay.js")
        ).connectRemote({
          dir: stateDir,
          url: hostUrl,
          hostId: hostDeviceId!,
          signal: io.signal,
          hostKey: hostPublicKeyBase64!,
        })
      : (() => {
          const discovery = readDaemonDiscovery(stateDir);
          return {
            client: createLocalUdsClient({
              socketPath: discovery.socketPath,
              token: discovery.token,
            }),
            clientKind: "local" as const,
          };
        })();

  const { client, clientKind } = connection;
  const print = (val: unknown) => {
    const out = formatOutput(val, ndjson);
    if (out.length > 0) io.stdout(out);
  };

  const ctx: ConnectedCliContext = {
    client,
    clientKind,
    deviceId,
    stateDir,
    ...(hostUrl ? { hostUrl } : {}),
    ndjson,
    io,
    print,
  };

  try {
    if (command === "status") {
      print(await client.health());
      return;
    }
    if (command === "bot") {
      const { runBots } = await import("./commands/bots.js");
      if (
        clientKind === "local" &&
        (rest[0] === "knowledge" ||
          rest[0] === "plans" ||
          rest[0] === "jobs" ||
          rest[0] === "automations")
      ) {
        const session = readStoredCliAuth(stateDir);
        if (session) await client.botPlans.session({ source: "cli", expiresAt: session.expiresAt });
      }
      await runBots(client, rest, { remote: clientKind === "remote", print });
      return;
    }
    if (command === "skills") {
      print(await client.skills.list());
      return;
    }
    if (command === "stop") {
      print(await client.daemon.shutdown({ reason: "cli stop" }));
      return;
    }

    if (command && (await handleWorkspaceOpsCommand(command, rest, ctx))) {
      return;
    }
    if (command && (await handleProactiveOpsCommand(command, rest, ctx))) {
      return;
    }

    throw new Error(`Unknown command "${command}". Run "kipivo --help" for usage.`);
  } finally {
    if (connection.close) {
      await connection.close();
    }
  }
}
