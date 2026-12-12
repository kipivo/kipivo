import { refreshLocalSession, sessionValid } from "@kipivo/client";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export interface StoredCliAuth {
  accessToken: string;
  expiresAt: string;
  apiUrl: string;
  webOrigin: string;
  deviceId: string;
  verifiedAt?: number;
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    createdAt: string;
  };
}

export interface CliAuthHooks {
  openBrowser?: (url: string) => void | Promise<void>;
  fetchImpl?: typeof fetch;
}

function defaultStateDir(stateDir?: string): string {
  return stateDir ?? path.join(os.homedir(), ".kipivo");
}

export function cliAuthFilePath(stateDir?: string): string {
  return path.join(defaultStateDir(stateDir), "auth.json");
}

function toBase64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function createPkceAndState(): { codeVerifier: string; codeChallenge: string; state: string } {
  const codeVerifier = toBase64Url(randomBytes(32));
  const codeChallenge = toBase64Url(createHash("sha256").update(codeVerifier).digest());
  const state = toBase64Url(randomBytes(16));
  return { codeVerifier, codeChallenge, state };
}

function openSystemBrowser(url: string): void {
  const platform = process.platform;
  if (platform === "darwin") {
    const child = spawn("open", [url], { stdio: "ignore", detached: true });
    child.unref();
    return;
  }
  if (platform === "win32") {
    const child = spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true });
    child.unref();
    return;
  }
  const child = spawn("xdg-open", [url], { stdio: "ignore", detached: true });
  child.unref();
}

function writeSecureJson(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  if (process.platform !== "win32") {
    fs.chmodSync(tmpPath, 0o600);
  }
  fs.renameSync(tmpPath, filePath);
  if (process.platform !== "win32") {
    fs.chmodSync(filePath, 0o600);
  }
}

export function readStoredCliAuth(stateDir?: string): StoredCliAuth | null {
  const filePath = cliAuthFilePath(stateDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as StoredCliAuth;
    if (!parsed.accessToken || !parsed.user?.id || !parsed.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function runCliAuthLogin(options: {
  stateDir?: string;
  webOrigin?: string;
  apiUrl?: string;
  deviceId?: string;
  noBrowser?: boolean;
  timeoutMs?: number;
  hooks?: CliAuthHooks;
  onAuthorizeUrl?: (url: string) => void;
}): Promise<{
  authenticated: true;
  user: StoredCliAuth["user"];
  expiresAt: string;
  deviceId: string;
  authFilePath: string;
}> {
  const webOrigin = (
    options.webOrigin ??
    process.env.KIPIVO_WEB_ORIGIN ??
    "https://kipivo.com"
  ).replace(/\/+$/, "");
  const apiUrl = (options.apiUrl ?? process.env.KIPIVO_API_URL ?? "https://api.kipivo.com").replace(
    /\/+$/,
    "",
  );
  const deviceId =
    options.deviceId ??
    `cli-${os
      .hostname()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")}`;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const fetchImpl = options.hooks?.fetchImpl ?? globalThis.fetch;

  const { codeVerifier, codeChallenge, state } = createPkceAndState();

  const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>(
    (resolve, reject) => {
      let settled = false;
      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/callback") {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("Not found");
          return;
        }
        const receivedCode = reqUrl.searchParams.get("code");
        const receivedState = reqUrl.searchParams.get("state");
        if (!receivedCode || receivedState !== state) {
          res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
          res.end("<h1>Invalid Kipivo CLI callback</h1><p>State mismatch or missing code.</p>");
          return;
        }

        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          "<h1>Kipivo CLI Authorized</h1><p>You can close this tab and return to your terminal.</p>",
        );

        if (!settled) {
          settled = true;
          clearTimeout(timer);
          server.close();
          const addr = server.address();
          const port = typeof addr === "object" && addr ? addr.port : 0;
          resolve({
            code: receivedCode,
            redirectUri: `http://127.0.0.1:${port}/callback`,
          });
        }
      });

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          server.close();
          reject(new Error("Timed out waiting for browser authorization callback"));
        }
      }, timeoutMs);

      server.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          clearTimeout(timer);
          server.close();
          reject(new Error("Failed to bind loopback callback port"));
          return;
        }
        const callbackUri = `http://127.0.0.1:${addr.port}/callback`;
        const authorize = new URL(`${webOrigin}/cli-sign-in`);
        authorize.searchParams.set("code_challenge", codeChallenge);
        authorize.searchParams.set("code_challenge_method", "S256");
        authorize.searchParams.set("state", state);
        authorize.searchParams.set("redirect_uri", callbackUri);

        const authorizeUrl = authorize.toString();
        options.onAuthorizeUrl?.(authorizeUrl);
        if (!options.noBrowser) {
          try {
            if (options.hooks?.openBrowser) {
              void options.hooks.openBrowser(authorizeUrl);
            } else {
              openSystemBrowser(authorizeUrl);
            }
          } catch {
            // Fall back to printed URL
          }
        }
      });
    },
  );

  const exchangeRes = await fetchImpl(`${apiUrl}/api/auth/native/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      codeVerifier,
      redirectUri,
      surface: "cli",
    }),
  });
  if (!exchangeRes.ok) {
    throw new Error(`Token exchange failed with HTTP ${exchangeRes.status}`);
  }
  const exchanged = (await exchangeRes.json()) as {
    accessToken: string;
    expiresAt: string;
    user: StoredCliAuth["user"];
  };

  if (!exchanged.accessToken || !exchanged.user?.id || !sessionValid(exchanged.expiresAt))
    throw new Error("Invalid login session");
  const authFilePath = cliAuthFilePath(options.stateDir);
  const record: StoredCliAuth = {
    verifiedAt: Date.now(),
    accessToken: exchanged.accessToken,
    expiresAt: exchanged.expiresAt,
    apiUrl,
    webOrigin,
    deviceId,
    user: exchanged.user,
  };
  writeSecureJson(authFilePath, record);

  return {
    authenticated: true,
    user: exchanged.user,
    expiresAt: exchanged.expiresAt,
    deviceId,
    authFilePath,
  };
}

export function getCliAuthStatus(stateDir?: string): {
  authenticated: boolean;
  expired?: boolean;
  user?: StoredCliAuth["user"];
  expiresAt?: string;
  apiUrl?: string;
  deviceId?: string;
} {
  const record = readStoredCliAuth(stateDir);
  if (!record) {
    return { authenticated: false };
  }
  const expired = !sessionValid(record.expiresAt);
  if (expired) fs.rmSync(cliAuthFilePath(stateDir), { force: true });
  return {
    authenticated: !expired,
    expired,
    user: record.user,
    expiresAt: record.expiresAt,
    apiUrl: record.apiUrl,
    deviceId: record.deviceId,
  };
}

export async function runCliAuthLogout(options: {
  stateDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; cleared: boolean }> {
  const record = readStoredCliAuth(options.stateDir);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const filePath = cliAuthFilePath(options.stateDir);
  const cleared = fs.existsSync(filePath);
  if (cleared) fs.unlinkSync(filePath);
  if (record) {
    await fetchImpl(`${record.apiUrl}/api/auth/sign-out`, {
      method: "POST",
      signal: AbortSignal.timeout(2000),
      headers: {
        authorization: `Bearer ${record.accessToken}`,
      },
    }).catch(() => {});
  }

  return { ok: true, cleared };
}

export async function requireCliSession(
  stateDir?: string,
  fetchImpl?: typeof fetch,
): Promise<StoredCliAuth> {
  const record = readStoredCliAuth(stateDir);
  const file = cliAuthFilePath(stateDir);
  if (record && sessionValid(record.expiresAt)) {
    if (Date.now() - (record.verifiedAt ?? 0) < 86400000) return record;
    const updated = await refreshLocalSession(record, record.apiUrl, fetchImpl);
    if (readStoredCliAuth(stateDir)?.accessToken === record.accessToken) {
      if (updated) {
        if (updated !== record) writeSecureJson(file, { ...updated, verifiedAt: Date.now() });
        return updated;
      }
      fs.rmSync(file, { force: true });
    }
  } else fs.rmSync(file, { force: true });
  throw new Error("Sign in online with kipivo auth login to continue.");
}
