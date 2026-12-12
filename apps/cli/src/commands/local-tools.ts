import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runnerBinaryFromEnv } from "../env.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../uds-client.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checkedAt: string;
  stateDir: string;
  checks: DoctorCheck[];
}

export interface HostProfile {
  hostId: string;
  label: string;
  url: string;
  publicKeyBase64: string;
  relayToken?: string;
  addedAt: string;
}

export interface HostsConfig {
  activeHostId: string | null;
  hosts: HostProfile[];
}

export interface McpServerEntry {
  id: string;
  name: string;
  transport: "http" | "stdio";
  endpoint?: string;
  command?: string;
  args?: string[];
  enabled: boolean;
  addedAt: string;
}

function resolveStateDir(stateDir?: string): string {
  return stateDir ?? path.join(os.homedir(), ".kipivo");
}

function writeSecureJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  if (process.platform !== "win32") {
    fs.chmodSync(tmpPath, 0o600);
  }
  fs.renameSync(tmpPath, filePath);
  if (process.platform !== "win32") {
    fs.chmodSync(filePath, 0o600);
  }
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export async function runDoctorCheck(stateDir?: string, signedIn = true): Promise<DoctorReport> {
  const dir = resolveStateDir(stateDir);
  const checks: DoctorCheck[] = [];

  // 1. Node version >= 24
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  checks.push({
    name: "node_runtime",
    ok: major >= 24,
    detail: `Node.js v${process.versions.node}`,
  });

  // 2. Built-in node:sqlite + FTS5
  try {
    const sqlite = await import("node:sqlite");
    const db = new sqlite.DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE _kipivo_fts_check USING fts5(content);");
    db.close();
    checks.push({
      name: "node_sqlite_fts5",
      ok: true,
      detail: "node:sqlite DatabaseSync + FTS5 operational",
    });
  } catch (err) {
    checks.push({
      name: "node_sqlite_fts5",
      ok: false,
      detail: err instanceof Error ? err.message : "node:sqlite unavailable",
    });
  }

  // 3. Git binary
  try {
    const gitVersion = execFileSync("git", ["--version"], { encoding: "utf8" }).trim();
    checks.push({ name: "git", ok: true, detail: gitVersion });
  } catch (err) {
    checks.push({
      name: "git",
      ok: false,
      detail: err instanceof Error ? err.message : "git not found",
    });
  }

  // 4. kipivod Runner binary discovery
  const candidateBinaries = [
    runnerBinaryFromEnv(),
    path.join(process.cwd(), "target", "debug", "kipivod"),
    path.join(process.cwd(), "target", "release", "kipivod"),
    path.join(dir, "bin", "kipivod"),
  ].filter((p): p is string => Boolean(p));
  const foundRunner = candidateBinaries.find((p) => fs.existsSync(p));
  checks.push({
    name: "runner_binary",
    ok: Boolean(foundRunner),
    detail: foundRunner
      ? `Found ${foundRunner}`
      : "kipivod binary not found (run cargo build --bin kipivod)",
  });

  if (!signedIn)
    return {
      stateDir: dir,
      ok: checks.every((c) => c.ok),
      checks,
      checkedAt: new Date().toISOString(),
    };
  // 5. Local daemon discovery & UDS permissions
  const infoPath = path.join(dir, "run", "core.json");
  if (fs.existsSync(infoPath)) {
    try {
      const discovery = readDaemonDiscovery(dir);
      const sockExists = fs.existsSync(discovery.socketPath);
      let modeDetail = "permissions ok";
      let modeOk = true;
      if (sockExists && process.platform !== "win32") {
        const mode = fs.statSync(discovery.socketPath).mode & 0o777;
        modeOk = mode === 0o600;
        modeDetail = `mode 0${mode.toString(8)}`;
      }
      const client = createLocalUdsClient({
        socketPath: discovery.socketPath,
        token: discovery.token,
      });
      const health = await client.health();
      checks.push({
        name: "local_daemon",
        ok: sockExists && modeOk && health.status === "ok",
        detail: `hostId=${health.hostId} runner=${health.runnerConnected ? "connected" : "disconnected"} (${modeDetail})`,
      });
    } catch (err) {
      checks.push({
        name: "local_daemon",
        ok: false,
        detail: err instanceof Error ? err.message : "Daemon unreachable",
      });
    }
  } else {
    checks.push({
      name: "local_daemon",
      ok: true,
      detail: "Daemon not running (start with: kipivo serve)",
    });
  }

  // 6. Secrets vault permissions
  const vaultPath = path.join(dir, "secrets.vault.json");
  if (fs.existsSync(vaultPath) && process.platform !== "win32") {
    const mode = fs.statSync(vaultPath).mode & 0o777;
    checks.push({
      name: "secrets_vault",
      ok: mode === 0o600,
      detail: `secrets.vault.json mode 0${mode.toString(8)}`,
    });
  } else {
    checks.push({
      name: "secrets_vault",
      ok: true,
      detail: fs.existsSync(vaultPath)
        ? "secrets.vault.json present"
        : "secrets.vault.json not yet initialized",
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    checkedAt: new Date().toISOString(),
    stateDir: dir,
    checks,
  };
}

// --- Local 0600 Secrets Vault (shared format with Tauri secret_store.rs) ---

function secretsVaultPath(stateDir?: string): string {
  return path.join(resolveStateDir(stateDir), "secrets.vault.json");
}

function validateSecretKey(key: string): void {
  if (!key || key.length > 128 || !/^[a-zA-Z0-9._:/-]+$/.test(key)) {
    throw new Error(`Invalid secret key "${key}"`);
  }
}

export function setLocalSecret(
  key: string,
  value: string,
  stateDir?: string,
): { ok: true; key: string } {
  validateSecretKey(key);
  const filePath = secretsVaultPath(stateDir);
  const map = readJsonFile<Record<string, string>>(filePath, {});
  map[key] = value;
  writeSecureJson(filePath, map);
  return { ok: true, key };
}

export function listLocalSecretKeys(stateDir?: string): string[] {
  const filePath = secretsVaultPath(stateDir);
  const map = readJsonFile<Record<string, string>>(filePath, {});
  return Object.keys(map).sort();
}

export function deleteLocalSecret(
  key: string,
  stateDir?: string,
): { ok: true; key: string; deleted: boolean } {
  validateSecretKey(key);
  const filePath = secretsVaultPath(stateDir);
  const map = readJsonFile<Record<string, string>>(filePath, {});
  const deleted = Object.prototype.hasOwnProperty.call(map, key);
  if (deleted) {
    delete map[key];
    writeSecureJson(filePath, map);
  }
  return { ok: true, key, deleted };
}

// --- Multi-Host Pairing & Profile Store ---

function hostsConfigPath(stateDir?: string): string {
  return path.join(resolveStateDir(stateDir), "hosts.json");
}

export function renderCompactAsciiQr(payload: string): string {
  // Deterministic compact terminal matrix visual for pairing URI quick-scan/preview
  const size = 15;
  const bytes = Buffer.from(payload, "utf8");
  const lines: string[] = [];
  for (let y = 0; y < size; y += 1) {
    let row = "";
    for (let x = 0; x < size; x += 1) {
      const inFinder = (x < 4 && y < 4) || (x >= size - 4 && y < 4) || (x < 4 && y >= size - 4);
      if (inFinder) {
        const border =
          x === 0 ||
          y === 0 ||
          x === 3 ||
          y === 3 ||
          x === size - 1 ||
          x === size - 4 ||
          y === size - 1 ||
          y === size - 4;
        row += border ? "██" : "  ";
      } else {
        const idx = (y * size + x) % Math.max(bytes.length, 1);
        const bit = ((bytes[idx] ?? 0) >> ((x + y) % 8)) & 1;
        row += bit ? "██" : "  ";
      }
    }
    lines.push(row);
  }
  return lines.join("\n");
}

export function createHostPairingTicket(input: {
  hostId?: string;
  relayUrl?: string;
  publicKeyBase64?: string;
  ttlSeconds?: number;
}): {
  hostId: string;
  pairingCode: string;
  publicKeyBase64: string;
  expiresAt: string;
  qrUri: string;
  asciiQr: string;
} {
  const hostId =
    input.hostId ??
    `host_${os
      .hostname()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")}`;
  const pairingCode = randomBytes(4).toString("hex").toUpperCase();
  const publicKeyBase64 = input.publicKeyBase64 ?? randomBytes(32).toString("base64");
  const expiresAt = new Date(Date.now() + (input.ttlSeconds ?? 300) * 1000).toISOString();
  const relayUrl = input.relayUrl ?? "http://127.0.0.1:3001/api/relay";
  const params = new URLSearchParams({
    hostId,
    code: pairingCode,
    pubkey: publicKeyBase64,
    relay: relayUrl,
    exp: expiresAt,
  });
  const qrUri = `kipivo://pair?${params.toString()}`;
  return {
    hostId,
    pairingCode,
    publicKeyBase64,
    expiresAt,
    qrUri,
    asciiQr: renderCompactAsciiQr(qrUri),
  };
}

export function listHostProfiles(stateDir?: string): HostsConfig {
  return readJsonFile<HostsConfig>(hostsConfigPath(stateDir), { activeHostId: null, hosts: [] });
}

export function upsertHostProfile(
  profile: Omit<HostProfile, "addedAt">,
  stateDir?: string,
): HostsConfig {
  const filePath = hostsConfigPath(stateDir);
  const current = listHostProfiles(stateDir);
  const filtered = current.hosts.filter((h) => h.hostId !== profile.hostId);
  const next: HostsConfig = {
    activeHostId: current.activeHostId ?? profile.hostId,
    hosts: [...filtered, { ...profile, addedAt: new Date().toISOString() }],
  };
  writeSecureJson(filePath, next);
  return next;
}

export function useHostProfile(hostId: string, stateDir?: string): HostsConfig {
  const filePath = hostsConfigPath(stateDir);
  const current = listHostProfiles(stateDir);
  if (!current.hosts.some((h) => h.hostId === hostId)) {
    throw new Error(`Unknown host profile: ${hostId}`);
  }
  const next: HostsConfig = { ...current, activeHostId: hostId };
  writeSecureJson(filePath, next);
  return next;
}

export function revokeHostProfile(
  hostId: string,
  stateDir?: string,
): { ok: true; removed: boolean; config: HostsConfig } {
  const filePath = hostsConfigPath(stateDir);
  const current = listHostProfiles(stateDir);
  const remaining = current.hosts.filter((h) => h.hostId !== hostId);
  const removed = remaining.length !== current.hosts.length;
  const next: HostsConfig = {
    activeHostId:
      current.activeHostId === hostId ? (remaining[0]?.hostId ?? null) : current.activeHostId,
    hosts: remaining,
  };
  writeSecureJson(filePath, next);
  return { ok: true, removed, config: next };
}

// --- Local MCP Server Registry ---

function mcpConfigPath(stateDir?: string): string {
  return path.join(resolveStateDir(stateDir), "mcp.json");
}

export function listMcpServers(stateDir?: string): McpServerEntry[] {
  return readJsonFile<McpServerEntry[]>(mcpConfigPath(stateDir), []);
}

export function addMcpServer(
  input: {
    name: string;
    transport: "http" | "stdio";
    endpoint?: string;
    command?: string;
    args?: string[];
  },
  stateDir?: string,
): McpServerEntry {
  const servers = listMcpServers(stateDir).filter((s) => s.name !== input.name);
  const entry: McpServerEntry = {
    id: `mcp_${randomUUID().slice(0, 8)}`,
    name: input.name,
    transport: input.transport,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    ...(input.command ? { command: input.command } : {}),
    ...(input.args ? { args: input.args } : {}),
    enabled: true,
    addedAt: new Date().toISOString(),
  };
  writeSecureJson(mcpConfigPath(stateDir), [...servers, entry]);
  return entry;
}

export function removeMcpServer(
  nameOrId: string,
  stateDir?: string,
): { ok: true; removed: boolean } {
  const servers = listMcpServers(stateDir);
  const next = servers.filter((s) => s.name !== nameOrId && s.id !== nameOrId);
  const removed = next.length !== servers.length;
  if (removed) {
    writeSecureJson(mcpConfigPath(stateDir), next);
  }
  return { ok: true, removed };
}

export async function testMcpServer(
  nameOrId: string,
  stateDir?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean; name: string; transport: string; detail: string }> {
  const entry = listMcpServers(stateDir).find((s) => s.name === nameOrId || s.id === nameOrId);
  if (!entry) {
    throw new Error(`MCP server not found: ${nameOrId}`);
  }
  if (entry.transport === "http") {
    if (!entry.endpoint) {
      return { ok: false, name: entry.name, transport: "http", detail: "Missing endpoint URL" };
    }
    try {
      const res = await fetchImpl(entry.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      return {
        ok: res.ok,
        name: entry.name,
        transport: "http",
        detail: `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        name: entry.name,
        transport: "http",
        detail: err instanceof Error ? err.message : "Network error",
      };
    }
  }

  return {
    ok: Boolean(entry.command),
    name: entry.name,
    transport: "stdio",
    detail: entry.command ? `Configured command: ${entry.command}` : "Missing stdio command",
  };
}
