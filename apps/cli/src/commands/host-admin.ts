import os from "node:os";
import path from "node:path";
import { formatOutput, hasFlag, parseFlag, parseIntFlag, type CliIo } from "../cli-args.js";
import { runnerBinaryFromEnv } from "../env.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../uds-client.js";
import { getCliAuthStatus, runCliAuthLogin, runCliAuthLogout } from "./auth.js";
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
} from "./local-tools.js";
import { runDaemonServiceCommand, runServeCommand } from "./serve.js";

export interface LocalAdminContext {
  command: string | undefined;
  rest: readonly string[];
  stateDir: string;
  deviceId: string;
  relayToken?: string;
  ndjson: boolean;
  io: CliIo;
}

const CLI_HELP_LINES = [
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
];

/**
 * Handles commands that run without opening an active Daemon RPC connection
 * (serve, daemon install/uninstall, auth, doctor, secrets, host, mcp, help).
 * Returns true if the command was handled.
 */
export async function handleLocalAdminCommand(ctx: LocalAdminContext): Promise<boolean> {
  const { command, rest, stateDir, deviceId, relayToken, ndjson, io } = ctx;

  if (command === "serve") {
    const runnerBinaryPath = parseFlag(rest, "--runner-bin") ?? runnerBinaryFromEnv();
    const projectRootForSkills = parseFlag(rest, "--project-root");
    await runServeCommand({
      ...(stateDir ? { stateDir } : {}),
      ...(runnerBinaryPath ? { runnerBinaryPath } : {}),
      ...(projectRootForSkills ? { projectRootForSkills } : {}),
    });
    return true;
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
      return true;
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

  if (command === "doctor") {
    const report = await runDoctorCheck(stateDir);
    io.stdout(formatOutput(report, ndjson));
    return true;
  }

  if (command === "secrets") {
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

  if (command === "host") {
    const sub = rest[0];
    if (sub === "identity" || sub === "publish") {
      const { linkIdentity, publishBots } = await import("./bot-relay.js");
      if (sub === "identity") {
        io.stdout(formatOutput(await linkIdentity(stateDir, parseFlag(rest, "--label")), ndjson));
        return true;
      }
      const workspaceId = parseFlag(rest, "--workspace"),
        peerId = parseFlag(rest, "--peer-id"),
        peerKey = parseFlag(rest, "--peer-pubkey");
      if (!workspaceId || !peerId || !peerKey)
        throw new Error("host publish requires --workspace, --peer-id and --peer-pubkey");
      await publishBots(
        stateDir,
        {
          workspaceId,
          peerId,
          peerKey,
          allowSource: hasFlag(rest, "--allow-source"),
          allowRun: hasFlag(rest, "--allow-run"),
          allowApproval: hasFlag(rest, "--allow-approval"),
        },
        {
          signal: io.signal ?? new AbortController().signal,
          ready: () => io.stdout(formatOutput({ status: "online", workspaceId }, ndjson)),
        },
      );
      return true;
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
      return true;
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
      return true;
    }
    if (sub === "list") {
      io.stdout(formatOutput(listHostProfiles(stateDir), ndjson));
      return true;
    }
    if (sub === "use") {
      const targetId = parseFlag(rest, "--host-id") ?? rest[1];
      if (!targetId) throw new Error("Usage: kipivo host use <hostId>");
      io.stdout(formatOutput(useHostProfile(targetId, stateDir), ndjson));
      return true;
    }
    if (sub === "revoke") {
      const targetId = parseFlag(rest, "--host-id") ?? rest[1];
      if (!targetId) throw new Error("Usage: kipivo host revoke <hostId>");
      io.stdout(formatOutput(revokeHostProfile(targetId, stateDir), ndjson));
      return true;
    }
    throw new Error("Usage: kipivo host <identity|publish|pair|add|list|use|revoke> ...");
  }

  if (command === "mcp") {
    const sub = rest[0];
    if (sub === "list") {
      io.stdout(formatOutput(listMcpServers(stateDir), ndjson));
      return true;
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
      return true;
    }
    if (sub === "remove") {
      const nameOrId = parseFlag(rest, "--name") ?? rest[1];
      if (!nameOrId) throw new Error("Usage: kipivo mcp remove <name|id>");
      io.stdout(formatOutput(removeMcpServer(nameOrId, stateDir), ndjson));
      return true;
    }
    if (sub === "test") {
      const nameOrId = parseFlag(rest, "--name") ?? rest[1];
      if (!nameOrId) throw new Error("Usage: kipivo mcp test <name|id>");
      io.stdout(
        formatOutput(await testMcpServer(nameOrId, stateDir, io.authHooks?.fetchImpl), ndjson),
      );
      return true;
    }
    throw new Error("Usage: kipivo mcp <list|add|remove|test> ...");
  }

  if (!command || command === "--help" || command === "-h") {
    io.stdout(CLI_HELP_LINES.join("\n"));
    return true;
  }

  return false;
}
