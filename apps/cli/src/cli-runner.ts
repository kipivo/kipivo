import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type { CoreRpcClient } from "@kipivo/client";
import type { ClientKind, CommandBody, SteerMode } from "@kipivo/protocol/client";
import type {
  ApprovalDecision,
  ApprovalScopeGrant,
  MergeStrategy,
  PtyOwner,
  PtySignal,
} from "@kipivo/protocol/domain";
import {
  validDesktopProfile,
  activeUserDir,
  getCliAuthStatus,
  requireCliSession,
  readStoredCliAuth,
  runCliAuthLogin,
  runCliAuthLogout,
  type CliAuthHooks,
} from "./commands/auth.js";
import {
  addMcpServer,
  createHostPairingTicket,
  deleteLocalSecret,
  listHostProfiles,
  listLocalSecretKeys,
  listMcpServers,
  removeMcpServer,
  revokeHostProfile,
  runDoctorCheck,
  setLocalSecret,
  testMcpServer,
  upsertHostProfile,
  useHostProfile,
} from "./commands/local-tools.js";
import { runPtyAttach } from "./commands/pty-attach.js";
import { runDaemonServiceCommand, runServeCommand } from "./commands/serve.js";
import { runnerBinaryFromEnv, stateDirectoryFromEnv } from "./env.js";
import { createLocalUdsClient, readDaemonDiscovery, streamLocalUdsEvents } from "./uds-client.js";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  stdin?: Readable & { isTTY?: boolean; setRawMode?: (raw: boolean) => void };
  signal?: AbortSignal;
  authHooks?: CliAuthHooks;
  createClient?: (options: {
    stateDir?: string;
    hostUrl?: string;
    hostPublicKeyBase64?: string;
    relayToken?: string;
    deviceId: string;
  }) => Promise<{ client: CoreRpcClient; clientKind: ClientKind; close?: () => Promise<void> }>;
}

function parseFlag(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function hasFlag(args: readonly string[], flag: string): boolean {
  return args.includes(flag);
}

function parseIntFlag(
  args: readonly string[],
  flag: string,
  fallback?: number,
): number | undefined {
  const raw = parseFlag(args, flag);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid integer for ${flag}: ${raw}`);
  }
  return parsed;
}

function parseRepeatedMapFlags(args: readonly string[], flag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== flag) continue;
    const entry = args[i + 1];
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq > 0 && eq < entry.length - 1) {
      result[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  }
  return result;
}

function formatOutput(value: unknown, ndjson: boolean): string {
  if (ndjson) {
    if (Array.isArray(value)) {
      return value.map((item) => JSON.stringify(item)).join("\n");
    }
    return JSON.stringify(value);
  }
  return JSON.stringify(value, null, 2);
}

function buildEnvelope(input: {
  clientKind: ClientKind;
  deviceId: string;
  workspaceId: string;
  expectedVersion?: number;
  body: CommandBody;
}) {
  const now = Date.now();
  return {
    v: 1 as const,
    commandId: `cmd_${randomUUID()}`,
    clientKind: input.clientKind,
    deviceId: input.deviceId,
    workspaceId: input.workspaceId,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    nonce: `nonce_${randomUUID()}`,
    ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    body: input.body,
  };
}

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

  if (command === "serve") {
    const runnerBinaryPath = parseFlag(rest, "--runner-bin") ?? runnerBinaryFromEnv();
    const projectRootForSkills = parseFlag(rest, "--project-root");
    await runServeCommand({
      ...(stateDir ? { stateDir } : {}),
      ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
      ...(projectRootForSkills ? { projectRootForSkills } : {}),
    });
    return;
  }

  if (command === "daemon") {
    const sub = rest[0];
    if (sub === "install" || sub === "uninstall") {
      const effectiveStateDir = stateDir ?? path.join(os.homedir(), ".kipivo");
      const kipivoBinPath = parseFlag(rest, "--bin");
      const runnerBinaryPath = parseFlag(rest, "--runner-bin") ?? runnerBinaryFromEnv();
      const result = await runDaemonServiceCommand({
        action: sub,
        stateDir: effectiveStateDir,
        ...(kipivoBinPath ? { kipivoBinPath } : {}),
        ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
      });
      io.stdout(formatOutput(result, ndjson));
      return;
    }
    throw new Error(
      "Usage: kipivo daemon <install|uninstall> [--state-dir <path>] [--bin <kipivo>] [--runner-bin <kipivod>]",
    );
  }

  if (command === "auth") {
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
      return;
    }
    if (sub === "status") {
      io.stdout(formatOutput(getCliAuthStatus(stateDir), ndjson));
      return;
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
      return;
    }
    throw new Error(
      "Usage: kipivo auth <login|status|logout> [--web-origin <url>] [--api-url <url>]",
    );
  }

  if (command === "doctor") {
    const report = await runDoctorCheck(stateDir);
    io.stdout(formatOutput(report, ndjson));
    return;
  }

  if (command === "secrets") {
    const sub = rest[0];
    if (sub === "list") {
      io.stdout(formatOutput({ keys: listLocalSecretKeys(stateDir) }, ndjson));
      return;
    }
    if (sub === "set") {
      const key = parseFlag(rest, "--key") ?? rest[1];
      const value = parseFlag(rest, "--value") ?? rest[2];
      if (!key || value === undefined) {
        throw new Error("Usage: kipivo secrets set --key <name> --value <secret>");
      }
      io.stdout(formatOutput(setLocalSecret(key, value, stateDir), ndjson));
      return;
    }
    if (sub === "delete") {
      const key = parseFlag(rest, "--key") ?? rest[1];
      if (!key) {
        throw new Error("Usage: kipivo secrets delete --key <name>");
      }
      io.stdout(formatOutput(deleteLocalSecret(key, stateDir), ndjson));
      return;
    }
    throw new Error("Usage: kipivo secrets <set|list|delete> ...");
  }

  if (command === "host") {
    const sub = rest[0];
    if (sub === "identity" || sub === "publish") {
      const { linkIdentity, publishBots } = await import("./commands/bot-relay.js");
      if (sub === "identity") {
        io.stdout(formatOutput(await linkIdentity(stateDir, parseFlag(rest, "--label")), ndjson));
        return;
      }
      const workspaceId = parseFlag(rest, "--workspace"),
        peerId = parseFlag(rest, "--peer-id"),
        peerKey = parseFlag(rest, "--peer-pubkey");
      if (!workspaceId || !peerId || !peerKey)
        throw new Error("host publish requires --workspace, --peer-id and --peer-pubkey");
      return publishBots(
        stateDir,
        {
          workspaceId,
          peerId,
          peerKey,
          allowSource: hasFlag(rest, "--allow-source"),
          allowRun: hasFlag(rest, "--allow-run"),
          allowApproval: hasFlag(rest, "--allow-approval"),
        },
        io.signal ?? new AbortController().signal,
        () => io.stdout(formatOutput({ status: "online", workspaceId }, ndjson)),
      );
    }
    if (sub === "pair") {
      const pairHostId = parseFlag(rest, "--host-id");
      const relayUrl = parseFlag(rest, "--relay-url");
      const pubkey = parseFlag(rest, "--pubkey");
      const ttlSeconds = parseIntFlag(rest, "--ttl");
      const ticket = createHostPairingTicket({
        ...(pairHostId ? { hostId: pairHostId } : {}),
        ...(relayUrl ? { relayUrl } : {}),
        ...(pubkey ? { publicKeyBase64: pubkey } : {}),
        ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
      });
      if (ndjson) {
        io.stdout(formatOutput(ticket, true));
      } else {
        io.stdout(
          [
            `Host Pairing Ticket (${ticket.hostId})`,
            `Code:    ${ticket.pairingCode}`,
            `Expires: ${ticket.expiresAt}`,
            `URI:     ${ticket.qrUri}`,
            "",
            ticket.asciiQr,
          ].join("\n"),
        );
      }
      return;
    }
    if (sub === "add") {
      const addHostId = parseFlag(rest, "--host-id") ?? rest[1];
      const label = parseFlag(rest, "--label") ?? addHostId;
      const url = parseFlag(rest, "--url");
      const pubkey = parseFlag(rest, "--pubkey");
      if (!addHostId || !label || !url || !pubkey) {
        throw new Error(
          "Usage: kipivo host add --host-id <id> --url <relayUrl> --pubkey <b64> [--label <name>]",
        );
      }
      io.stdout(
        formatOutput(
          upsertHostProfile(
            {
              hostId: addHostId,
              label,
              url,
              publicKeyBase64: pubkey,
              ...(relayToken ? { relayToken } : {}),
            },
            stateDir,
          ),
          ndjson,
        ),
      );
      return;
    }
    if (sub === "list") {
      io.stdout(formatOutput(listHostProfiles(stateDir), ndjson));
      return;
    }
    if (sub === "use") {
      const targetId = parseFlag(rest, "--host-id") ?? rest[1];
      if (!targetId) throw new Error("Usage: kipivo host use <hostId>");
      io.stdout(formatOutput(useHostProfile(targetId, stateDir), ndjson));
      return;
    }
    if (sub === "revoke") {
      const targetId = parseFlag(rest, "--host-id") ?? rest[1];
      if (!targetId) throw new Error("Usage: kipivo host revoke <hostId>");
      io.stdout(formatOutput(revokeHostProfile(targetId, stateDir), ndjson));
      return;
    }
    throw new Error("Usage: kipivo host <identity|publish|pair|add|list|use|revoke> ...");
  }

  if (command === "mcp") {
    const sub = rest[0];
    if (sub === "list") {
      io.stdout(formatOutput(listMcpServers(stateDir), ndjson));
      return;
    }
    if (sub === "add") {
      const name = parseFlag(rest, "--name") ?? rest[1];
      const transport = (parseFlag(rest, "--transport") ?? "http") as "http" | "stdio";
      const endpoint = parseFlag(rest, "--endpoint");
      const cmd = parseFlag(rest, "--command");
      const rawArgs = parseFlag(rest, "--args");
      if (!name) {
        throw new Error(
          "Usage: kipivo mcp add --name <name> --transport http|stdio [--endpoint <url> | --command <bin>]",
        );
      }
      io.stdout(
        formatOutput(
          addMcpServer(
            {
              name,
              transport,
              ...(endpoint ? { endpoint } : {}),
              ...(cmd ? { command: cmd } : {}),
              ...(rawArgs ? { args: rawArgs.split(" ").filter(Boolean) } : {}),
            },
            stateDir,
          ),
          ndjson,
        ),
      );
      return;
    }
    if (sub === "remove") {
      const nameOrId = parseFlag(rest, "--name") ?? rest[1];
      if (!nameOrId) throw new Error("Usage: kipivo mcp remove <name|id>");
      io.stdout(formatOutput(removeMcpServer(nameOrId, stateDir), ndjson));
      return;
    }
    if (sub === "test") {
      const nameOrId = parseFlag(rest, "--name") ?? rest[1];
      if (!nameOrId) throw new Error("Usage: kipivo mcp test <name|id>");
      io.stdout(
        formatOutput(await testMcpServer(nameOrId, stateDir, io.authHooks?.fetchImpl), ndjson),
      );
      return;
    }
    throw new Error("Usage: kipivo mcp <list|add|remove|test> ...");
  }

  if (!command || command === "--help" || command === "-h") {
    io.stdout(
      [
        "Usage: kipivo <command> [options]",
        "",
        "Commands:",
        "  auth <login|status|logout>   Account sign-in, session status and sign-out",
        "  doctor                       Check Node 24 sqlite/FTS5, Git, Runner, UDS & vault",
        "  serve                        Start local Core daemon over UDS",
        "  daemon <install|uninstall>   Install or remove OS background daemon service",
        "  status                       Show daemon health",
        "  bot templates | create --template <id> | copy --bot <id> --name <name> | disable|enable|delete --bot <id> [--confirm]",
        "  bot threads --bot <id> [--search <query>] [--archived]",
        "  bot thread --bot <id> --thread <id> [--title <title>|--pin|--unpin|--archive|--restore]",
        "  bot skills list|enable|disable --bot <id> [--name <skill>]",
        "  bot usage [configure --tokens <n|off> --usd <n|off> --light <profile|off> --profile <name> --input-rate <n> --output-rate <n> --confirm] --bot <id>",
        "  bot summary --bot <id> --thread <id> [--project <id> ...] [--search <query>]",
        "  bot follow-ups --bot <id>",
        "  bot guides list|draft|save|remove --bot <id> [--project <id> --run <id>] [--title <title> --text <text> --enabled] [--id <id> --version <n>] [--confirm]",
        "  bot review --bot <id> [--project <id>]",
        "  bot automations create --bot <id> --project <id> --from-run <id> --name <name> --daily <HH:mm> --timezone <zone> --max-runs <n> --failure-limit <n>",
        "  bot lessons list --bot <id> [--project <id>]",
        "  bot lessons preview --bot <id> --run <id>",
        "  bot lessons save --bot <id> --run <id> --digest <digest> --text <reviewed-text> [--key <key>] --confirm",
        "  bot memory list|preview|source|save|accept|reject|delete --bot <id> [--id <id>] [--turn <id>] [--project <id>|--global] [--text <text>]",
        "    [--key K] [--search Q] [--source chat|manual|run] [--replace ID --version N --confirm]",
        "  bot knowledge list|build|watch|unwatch|clear|search --bot <id> [--project <id>] [--query <text>] [--mode hybrid|keyword|semantic] [--confirm]",
        "  bot knowledge graph|note|forget --bot <id> --project <id> [--kind decision|experience --text <text>] [--id <id>] [--confirm]",
        "  bot knowledge partners|shares --bot <id>",
        "  bot knowledge share --bot <id> --project <id> --revision <revision> --job <id> --recipient <id> --confirm",
        "  bot knowledge accept|revoke --bot <id> --id <share> --confirm",
        "  bot knowledge shared-search --bot <id> --id <share> --query <text> [--mode hybrid|keyword|semantic]",
        "  bot sandbox check|probe <local|container|remote>",
        "  bot sandbox prepare <container|remote> --confirm",
        "  bot sandbox preview --root <directory> [--paths]",
        "  bot mcp list|history --bot <id> [--before <call-id>]",
        "  bot mcp install --bot <id> --server <name> --endpoint http://127.0.0.1:8000/mcp [--version <n>] --confirm",
        "  bot mcp permissions|remove --bot <id> --server <name> --version <n> [--allow name1,name2|none] --confirm",
        "  bot mcp preview|invoke --bot <id> --server <name> --version <n> --tool <name> [--args <JSON>] [--id <call-id> --digest <digest> --confirm]",
        "  bot mcp cancel --bot <id> --id <call-id> --digest <digest>",
        "  bot automations preview|create --bot <id> --instruction 'every day at 9 am check CI' [--timezone <zone>] [--thread <id> --project <id>]",
        "  bot automations list|create|get|history|enable|pause|refresh|remove --bot <id> [--id <id>] [--digest <digest> --confirm]",
        "    create --thread <id> --project <id> --name <name> --prompt <text> --max-runs <n> --failure-limit <n>",
        "    choose (--describe <time>|--daily HH:mm|--weekdays HH:mm|--interval <seconds>) [--timezone <zone>]",
        "    or --on github_issue|github_pr|github_ci_failed --repo owner/repo",
        "    or --on git_commit | --on file_changed --file <relative-path> | --on check_failed",
        "  bot jobs board|report|plan|revise (see bot jobs --help)",
        "  bot list [--workspace <id>]",
        "  bot assistant --bot <id> [--scan]",
        "  bot signal --bot <id> --source <name> --nonce <id> --summary <text> [--goal <id>]",
        "  bot brief --bot <id> [--since <ISO>] [--before <run-id>]",
        "  bot create|update [--bot <id>] [--name <name>] [--model <profile>] [--avatar <text>] [--instructions <text>] [--skills a,b] [--environment local|container|remote]",
        "  bot bind --bot <id> --root <path> [--access read|write] [--name <name>]",
        "  bot access|unbind --bot <id> --project <id> [--access read|write]",
        "  bot ask --bot <id> --message <text> [--model <profile> | --auto-route] [--project <id> ... | --no-projects] [--thread <id>] [--search <literal>|--smart-search] [--request-id <uuid>]",
        "  bot threads|history|remember --bot <id> [--thread <id>] [--before <turn>] [--memory <text>]",
        "  bot run --bot <id> --project <id> --turn <id> --prompt <task> [--environment local|container|remote] --confirm",
        "  bot plans preview --describe <time> [--timezone <zone>] (use --confirm for create/edit)",
        "  bot plans preview|list|create|update|pause|resume|remove|run|history|reports|read [--bot <id>]",
        "  stop                         Gracefully shut down daemon & Runner",
        "  workspaces [create]          List or create workspaces",
        "  projects <list|register>",
        "  task <create|list>",
        "  run <start|list|cancel|steer|diff|check|merge> | run --workspace <id> --project <id> --prompt <text>",
        "  approval <list|preview|respond>",
        "  review <comment|resolve|list>",
        "  pty <open|write|resize|signal|snapshot|attach|close>",
        "  goals <list|create|add-task|progress>",
        "  memory <list|record|resolve>",
        "  routines <list|create>",
        "  events [--follow]            Fetch or stream workspace events (--json for NDJSON)",
        "  search                       Full-text offline search",
        "  host <pair|add|list|use|revoke>",
        "  host identity [--label <name>]   Register and show this device public key",
        "  host publish --workspace <id> --peer-id <id> --peer-pubkey <base64> [--allow-source] [--allow-run] [--allow-approval]",
        "  secrets <set|list|delete>    Manage local 0600 secrets vault",
        "  mcp <list|add|remove|test>   Manage local MCP server registry",
        "  skills                       List discovered skills",
        "  backup <create|verify>",
        "  workspace <export|import>",
        "  diagnostics export",
        "",
        "Global flags:",
        "  --state-dir <path>           Overrides KIPIVO_STATE_DIR (default ~/.kipivo)",
        "  --json                       Emit compact JSON / NDJSON",
        "  --host <relayUrl>            Connect to pinned host (--host-id <id> --host-pubkey <b64>)",
      ].join("\n"),
    );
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

  try {
    switch (command) {
      case "status": {
        print(await client.health());
        return;
      }
      case "bot": {
        const { runBots } = await import("./commands/bots.js");
        if (
          clientKind === "local" &&
          (rest[0] === "knowledge" ||
            rest[0] === "plans" ||
            rest[0] === "jobs" ||
            rest[0] === "automations")
        ) {
          const session = readStoredCliAuth(stateDir);
          if (session)
            await client.botPlans.session({ source: "cli", expiresAt: session.expiresAt });
        }
        return await runBots(client, rest, clientKind === "remote", print);
      }
      case "skills": {
        print(await client.skills.list());
        return;
      }
      case "stop": {
        print(await client.daemon.shutdown({ reason: "cli stop" }));
        return;
      }
      case "workspaces": {
        const sub = rest[0];
        if (sub === "create") {
          const name = parseFlag(rest, "--name") ?? rest[1];
          if (!name) throw new Error("Usage: kipivo workspaces create --name <name>");
          print(await client.workspaces.create({ name }));
          return;
        }
        print(await client.workspaces.list());
        return;
      }
      case "projects": {
        const sub = rest[0];
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "register") {
          const name = parseFlag(rest, "--name");
          const kind = (parseFlag(rest, "--kind") ?? "git") as "git" | "directory";
          const rootPath = parseFlag(rest, "--root");
          const defaultBranch = parseFlag(rest, "--branch");
          if (!name || !rootPath) {
            throw new Error(
              "Usage: kipivo projects register --workspace <id> --name <name> --root <path> [--kind git|directory]",
            );
          }
          print(
            await client.projects.register({
              workspaceId,
              name,
              kind,
              rootPath,
              ...(defaultBranch ? { defaultBranch } : {}),
            }),
          );
          return;
        }
        print(await client.projects.list({ workspaceId }));
        return;
      }
      case "task": {
        const sub = rest[0];
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "list") {
          print(await client.tasks.list({ workspaceId }));
          return;
        }
        if (sub === "create") {
          const projectId = parseFlag(rest, "--project");
          const prompt = parseFlag(rest, "--prompt");
          if (!projectId || !prompt) {
            throw new Error(
              "Usage: kipivo task create --workspace <id> --project <id> --prompt <text>",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "task.create", projectId, prompt },
              }),
            ),
          );
          return;
        }
        throw new Error("Usage: kipivo task <create|list> --workspace <id> ...");
      }
      case "run": {
        const sub = rest[0];
        const modelProfile = parseFlag(rest, "--model");
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "list") {
          print(await client.runs.list({ workspaceId }));
          return;
        }
        if (sub === "diff" || sub === "check") {
          const runId = parseFlag(rest, "--run") ?? rest[1];
          if (!runId || !(await client.runs.list({ workspaceId })).some((r) => r.id === runId))
            throw new Error("Select a run in this workspace with --run");
          if (sub === "diff") {
            const result = await client.runs.diff({ runId });
            if (result.source === "unavailable") throw new Error("Git worktree unavailable");
            print(result);
            return;
          }
          const digest = parseFlag(rest, "--digest");
          if (!digest) throw new Error("Pass --digest from kipivo run diff");
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "check.run", runId, digest },
              }),
            ),
          );
          return;
        }
        if (sub === "start") {
          const taskId = parseFlag(rest, "--task") ?? rest[1];
          const executorMode = parseFlag(rest, "--mode") as "api" | "cli" | undefined;
          if (!taskId) throw new Error("Usage: kipivo run start --workspace <id> --task <taskId>");
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: {
                  type: "run.start",
                  ...(modelProfile ? { modelProfile, modelSelectionMode: "pinned" as const } : {}),
                  ...(hasFlag(rest, "--worktree-only") ? { mode: "worktree_only" as const } : {}),
                  taskId,
                  ...(executorMode ? { executorMode } : {}),
                },
              }),
            ),
          );
          return;
        }
        if (sub === "fork") {
          const parentRunId = parseFlag(rest, "--parent-run");
          const checkpointId = parseFlag(rest, "--checkpoint");
          const executorMode = parseFlag(rest, "--mode") as "api" | "cli" | undefined;
          if (!parentRunId || !checkpointId) {
            throw new Error(
              "Usage: kipivo run fork --workspace <id> --parent-run <runId> --checkpoint <checkpointId>",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: {
                  type: "run.fork",
                  parentRunId,
                  checkpointId,
                  ...(executorMode ? { executorMode } : {}),
                },
              }),
            ),
          );
          return;
        }
        if (sub === "cancel") {
          const runId = parseFlag(rest, "--run") ?? rest[1];
          const reason = parseFlag(rest, "--reason");
          const expectedVersion = parseIntFlag(rest, "--version");
          if (!runId) throw new Error("Usage: kipivo run cancel --workspace <id> --run <runId>");
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                body: {
                  type: "run.cancel",
                  runId,
                  ...(reason ? { reason } : {}),
                },
              }),
            ),
          );
          return;
        }
        if (sub === "steer") {
          const runId = parseFlag(rest, "--run") ?? rest[1];
          const message = parseFlag(rest, "--message");
          const mode = (parseFlag(rest, "--mode") ?? "queue") as SteerMode;
          if (!runId || !message) {
            throw new Error(
              "Usage: kipivo run steer --workspace <id> --run <runId> --message <text> [--mode queue|interrupt]",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "run.steer", runId, message, mode },
              }),
            ),
          );
          return;
        }
        if (sub === "merge") {
          const runId = parseFlag(rest, "--run") ?? rest[1];
          const strategy = (parseFlag(rest, "--strategy") ?? "squash") as MergeStrategy;
          const expectedHeadSha = parseFlag(rest, "--expected-head");
          const digest = parseFlag(rest, "--digest");
          if (!runId || !expectedHeadSha || !digest) {
            throw new Error(
              "Usage: kipivo run merge --workspace <id> --run <runId> [--strategy squash|rebase|ff|keep_branch] --expected-head <sha> --digest <reviewed-tree>",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "merge.execute", runId, strategy, expectedHeadSha, digest },
              }),
            ),
          );
          return;
        }
        // Shorthand: kipivo run --workspace <id> --project <id> --prompt <text>
        const projectId = parseFlag(rest, "--project");
        const prompt = parseFlag(rest, "--prompt");
        if (!projectId || !prompt) {
          throw new Error(
            "Usage: kipivo run <start|list|cancel|steer|diff|check|merge|fork> OR kipivo run --workspace <id> --project <id> --prompt <text>",
          );
        }
        const taskRes = await client.commands.execute(
          buildEnvelope({
            clientKind,
            deviceId,
            workspaceId,
            body: {
              type: "task.create",
              projectId,
              prompt,
              ...(modelProfile ? { modelProfile } : {}),
            },
          }),
        );
        if (!taskRes.ok) {
          throw new Error(`task.create failed: ${taskRes.code} ${taskRes.message}`);
        }
        const runRes = await client.commands.execute(
          buildEnvelope({
            clientKind,
            deviceId,
            workspaceId,
            body: {
              type: "run.start",
              taskId: String(taskRes.data.taskId),
              ...(hasFlag(rest, "--worktree-only") ? { mode: "worktree_only" as const } : {}),
            },
          }),
        );
        print({ task: taskRes, run: runRes });
        return;
      }
      case "approval": {
        const sub = rest[0];
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "list") {
          print(await client.approvals.list({ workspaceId }));
          return;
        }
        if (sub === "preview") {
          if (clientKind !== "local") throw new Error("Preview approvals on the host");
          const id = parseFlag(rest, "--approval"),
            digest = parseFlag(rest, "--digest");
          if (!id || !digest) throw new Error("Missing --approval or --digest");
          const preview = await client.approvals.preview({ workspaceId, id, digest });
          if (!preview) throw new Error("No live preview for this approval");
          print({ id, preview });
          return;
        }
        if (sub === "respond") {
          const approvalId = parseFlag(rest, "--approval") ?? rest[1];
          const decision = parseFlag(rest, "--decision") as ApprovalDecision | undefined;
          const digest = parseFlag(rest, "--digest");
          const scopeGrant = parseFlag(rest, "--scope") as ApprovalScopeGrant | undefined;
          const comment = parseFlag(rest, "--comment");
          const expectedVersion = parseIntFlag(rest, "--version");
          if (!approvalId || !decision || !digest) {
            throw new Error(
              "Usage: kipivo approval respond --workspace <id> --approval <id> --decision allow|deny --digest <sha256>",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                body: {
                  type: "approval.respond",
                  approvalId,
                  decision,
                  digest,
                  ...(scopeGrant ? { scopeGrant } : {}),
                  ...(comment ? { comment } : {}),
                },
              }),
            ),
          );
          return;
        }
        throw new Error("Usage: kipivo approval <list|preview|respond> --workspace <id> ...");
      }
      case "review": {
        const sub = rest[0];
        if (sub === "list") {
          const runId = parseFlag(rest, "--run") ?? rest[1];
          if (!runId) throw new Error("Usage: kipivo review list --run <runId>");
          print(await client.reviews.list({ runId }));
          return;
        }
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "comment") {
          const runId = parseFlag(rest, "--run");
          const file = parseFlag(rest, "--file");
          const lineStart = parseIntFlag(rest, "--line-start", 1);
          const lineEnd = parseIntFlag(rest, "--line-end", lineStart);
          const hunkHash = parseFlag(rest, "--hunk-hash") ?? "hunk_manual";
          const body = parseFlag(rest, "--body");
          const steerRun = hasFlag(rest, "--steer");
          const steerMode = parseFlag(rest, "--mode") as SteerMode | undefined;
          if (!runId || !file || !body || lineStart === undefined || lineEnd === undefined) {
            throw new Error(
              "Usage: kipivo review comment --workspace <id> --run <runId> --file <path> --line-start <n> [--line-end <n>] --body <text> [--steer]",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: {
                  type: "review.comment.add",
                  runId,
                  file,
                  lineStart,
                  lineEnd,
                  hunkHash,
                  body,
                  ...(steerRun ? { steerRun: true } : {}),
                  ...(steerMode ? { steerMode } : {}),
                },
              }),
            ),
          );
          return;
        }
        if (sub === "resolve") {
          const commentId = parseFlag(rest, "--comment") ?? rest[1];
          const expectedVersion = parseIntFlag(rest, "--version");
          if (!commentId) {
            throw new Error("Usage: kipivo review resolve --workspace <id> --comment <commentId>");
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                body: { type: "review.comment.resolve", commentId },
              }),
            ),
          );
          return;
        }
        throw new Error("Usage: kipivo review <comment|resolve|list> ...");
      }
      case "pty": {
        const sub = rest[0];
        if (sub === "snapshot") {
          const ptyId = parseFlag(rest, "--pty") ?? rest[1];
          if (!ptyId) throw new Error("Usage: kipivo pty snapshot --pty <ptyId>");
          const snapshot = await client.pty.snapshot({ ptyId });
          print(snapshot ?? { ptyId, status: "no_snapshot_yet" });
          return;
        }
        if (sub === "attach") {
          const ptyId = parseFlag(rest, "--pty") ?? rest[1];
          const workspaceId = parseFlag(rest, "--workspace");
          const once = hasFlag(rest, "--once");
          if (!ptyId) {
            throw new Error("Usage: kipivo pty attach --workspace <id> --pty <ptyId> [--once]");
          }
          if (once || !workspaceId || hostUrl) {
            const snapshot = await client.pty.snapshot({ ptyId });
            print(snapshot ?? { ptyId, status: "no_snapshot_yet" });
            return;
          }
          const discovery = readDaemonDiscovery(stateDir);
          const result = await runPtyAttach({
            client,
            clientKind,
            deviceId,
            workspaceId,
            ptyId,
            socketPath: discovery.socketPath,
            token: discovery.token,
            ...(io.stdin ? { stdin: io.stdin } : {}),
            ...(io.signal ? { signal: io.signal } : {}),
            writeOut(chunk) {
              io.stdout(chunk);
            },
          });
          if (ndjson) {
            io.stdout(formatOutput(result, true));
          }
          return;
        }
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "open") {
          const projectId = parseFlag(rest, "--project");
          const runId = parseFlag(rest, "--run");
          const owner = (parseFlag(rest, "--owner") ?? "human") as PtyOwner;
          const cols = parseIntFlag(rest, "--cols", 120) ?? 120;
          const rows = parseIntFlag(rest, "--rows", 32) ?? 32;
          if (!projectId) {
            throw new Error(
              "Usage: kipivo pty open --workspace <id> --project <id> [--cols 120 --rows 32]",
            );
          }
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: {
                  type: "pty.open",
                  projectId,
                  owner,
                  cols,
                  rows,
                  ...(runId ? { runId } : {}),
                },
              }),
            ),
          );
          return;
        }
        const ptyId = parseFlag(rest, "--pty") ?? rest[1];
        if (!ptyId) throw new Error(`Usage: kipivo pty ${sub ?? "<subcommand>"} --pty <ptyId>`);
        if (sub === "write") {
          const text = parseFlag(rest, "--data");
          if (text === undefined) throw new Error("Missing --data <text>");
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: {
                  type: "pty.write",
                  ptyId,
                  dataBase64: Buffer.from(text, "utf8").toString("base64"),
                },
              }),
            ),
          );
          return;
        }
        if (sub === "resize") {
          const cols = parseIntFlag(rest, "--cols", 120) ?? 120;
          const rows = parseIntFlag(rest, "--rows", 32) ?? 32;
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "pty.resize", ptyId, cols, rows },
              }),
            ),
          );
          return;
        }
        if (sub === "signal") {
          const signal = (parseFlag(rest, "--signal") ?? "SIGINT") as PtySignal;
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "pty.signal", ptyId, signal },
              }),
            ),
          );
          return;
        }
        if (sub === "close") {
          print(
            await client.commands.execute(
              buildEnvelope({
                clientKind,
                deviceId,
                workspaceId,
                body: { type: "pty.close", ptyId },
              }),
            ),
          );
          return;
        }
        throw new Error("Usage: kipivo pty <open|write|resize|signal|snapshot|attach|close> ...");
      }
      case "goals": {
        const sub = rest[0];
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "create") {
          const title = parseFlag(rest, "--title");
          const kind = parseFlag(rest, "--kind") as "outcome" | "ongoing" | undefined;
          const description = parseFlag(rest, "--description");
          if (!title) throw new Error("Usage: kipivo goals create --workspace <id> --title <text>");
          print(
            await client.goals.create({
              workspaceId,
              title,
              ...(kind ? { kind } : {}),
              ...(description ? { description } : {}),
            }),
          );
          return;
        }
        if (sub === "add-task") {
          const goalId = parseFlag(rest, "--goal");
          const title = parseFlag(rest, "--title");
          const worker = parseFlag(rest, "--worker") as "human" | "agent" | undefined;
          if (!goalId || !title) {
            throw new Error(
              "Usage: kipivo goals add-task --workspace <id> --goal <goalId> --title <text>",
            );
          }
          print(
            await client.goals.addTask({
              workspaceId,
              goalId,
              title,
              ...(worker ? { worker } : {}),
            }),
          );
          return;
        }
        if (sub === "progress") {
          const goalId = parseFlag(rest, "--goal");
          const summary = parseFlag(rest, "--summary");
          if (!goalId || !summary) {
            throw new Error(
              "Usage: kipivo goals progress --workspace <id> --goal <goalId> --summary <text>",
            );
          }
          print(await client.goals.recordProgress({ workspaceId, goalId, summary }));
          return;
        }
        print(await client.goals.list({ workspaceId }));
        return;
      }
      case "memory": {
        const sub = rest[0];
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "record") {
          const key = parseFlag(rest, "--key");
          const value = parseFlag(rest, "--value");
          const sourceRef = parseFlag(rest, "--source") ?? "cli";
          if (!key || !value) {
            throw new Error(
              "Usage: kipivo memory record --workspace <id> --key <key> --value <val>",
            );
          }
          print(await client.memory.record({ workspaceId, key, value, sourceRef }));
          return;
        }
        if (sub === "resolve") {
          const key = parseFlag(rest, "--key");
          const chosenValue = parseFlag(rest, "--value");
          const sourceRef = parseFlag(rest, "--source") ?? "cli:resolved";
          if (!key || !chosenValue) {
            throw new Error(
              "Usage: kipivo memory resolve --workspace <id> --key <key> --value <chosenVal>",
            );
          }
          print(await client.memory.resolveConflict({ workspaceId, key, chosenValue, sourceRef }));
          return;
        }
        print(await client.memory.list({ workspaceId }));
        return;
      }
      case "routines": {
        const sub = rest[0];
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) throw new Error("Missing --workspace <id>");
        if (sub === "create") {
          const name = parseFlag(rest, "--name");
          const prompt = parseFlag(rest, "--prompt");
          const intervalSeconds = parseIntFlag(rest, "--interval", 3600) ?? 3600;
          const goalId = parseFlag(rest, "--goal");
          if (!name || !prompt) {
            throw new Error(
              "Usage: kipivo routines create --workspace <id> --name <name> --prompt <text> [--interval 3600]",
            );
          }
          print(
            await client.routines.create({
              workspaceId,
              name,
              prompt,
              intervalSeconds,
              ...(goalId ? { goalId } : {}),
            }),
          );
          return;
        }
        print(await client.routines.list({ workspaceId }));
        return;
      }
      case "events": {
        const workspaceId = parseFlag(rest, "--workspace");
        if (!workspaceId) {
          throw new Error("Usage: kipivo events --workspace <id> [--after-seq 0] [--follow]");
        }
        const afterSeq = parseIntFlag(rest, "--after-seq", 0) ?? 0;
        const limit = parseIntFlag(rest, "--limit");
        if (hasFlag(rest, "--follow")) {
          const discovery = readDaemonDiscovery(stateDir);
          await streamLocalUdsEvents({
            socketPath: discovery.socketPath,
            token: discovery.token,
            workspaceId,
            afterSeq,
            ...(io.signal ? { signal: io.signal } : {}),
            onEvent(event) {
              io.stdout(JSON.stringify(event));
            },
          });
          return;
        }
        print(
          await client.events.list({
            workspaceId,
            afterSeq,
            ...(limit !== undefined ? { limit } : {}),
          }),
        );
        return;
      }
      case "search": {
        const workspaceId = parseFlag(rest, "--workspace");
        const query = parseFlag(rest, "--query");
        const limit = parseIntFlag(rest, "--limit");
        if (!workspaceId || query === undefined) {
          throw new Error("Usage: kipivo search --workspace <id> --query <text>");
        }
        print(
          await client.search.query({
            workspaceId,
            query,
            ...(limit !== undefined ? { limit } : {}),
          }),
        );
        return;
      }
      case "backup": {
        const sub = rest[0];
        if (sub === "create") {
          const outputDir = parseFlag(rest, "--out");
          print(await client.backup.create(outputDir ? { outputDir } : undefined));
          return;
        }
        if (sub === "verify") {
          const backupDbPath = rest[1] ?? parseFlag(rest, "--file");
          if (!backupDbPath) {
            throw new Error("Usage: kipivo backup verify <backup-db-path>");
          }
          print(await client.backup.verify({ backupDbPath }));
          return;
        }
        throw new Error("Usage: kipivo backup <create|verify> [--out <dir> | <backup-db-path>]");
      }
      case "workspace": {
        const sub = rest[0];
        if (sub === "export") {
          const workspaceId = parseFlag(rest, "--workspace") ?? rest[1];
          const outputPath = parseFlag(rest, "--out");
          if (!workspaceId) {
            throw new Error("Usage: kipivo workspace export <workspaceId> [--out <file>]");
          }
          print(
            await client.backup.exportWorkspace({
              workspaceId,
              ...(outputPath ? { outputPath } : {}),
            }),
          );
          return;
        }
        if (sub === "import") {
          const inputPath = parseFlag(rest, "--file") ?? rest[1];
          if (!inputPath) {
            throw new Error(
              "Usage: kipivo workspace import <file> [--remap <oldPath>=<newPath>] [--workspace-id <id>]",
            );
          }
          const projectPathMap = parseRepeatedMapFlags(rest, "--remap");
          const targetWorkspaceId = parseFlag(rest, "--workspace-id");
          print(
            await client.backup.importWorkspace({
              inputPath,
              ...(Object.keys(projectPathMap).length > 0 ? { projectPathMap } : {}),
              ...(targetWorkspaceId ? { targetWorkspaceId } : {}),
            }),
          );
          return;
        }
        throw new Error("Usage: kipivo workspace <export|import> ...");
      }
      case "diagnostics": {
        const sub = rest[0];
        if (sub !== "export") {
          throw new Error("Usage: kipivo diagnostics export [--out <file>]");
        }
        const outputPath = parseFlag(rest, "--out");
        print(await client.diagnostics.export(outputPath ? { outputPath } : undefined));
        return;
      }
      default: {
        throw new Error(`Unknown command "${command}". Run "kipivo --help" for usage.`);
      }
    }
  } finally {
    if (connection.close) {
      await connection.close();
    }
  }
}
