import net from "node:net";
import { dirname } from "node:path";
import { chmod, chown, lstat, mkdir, unlink } from "node:fs/promises";
import { BrowserError, failure, readJson, requestLimit, sockets } from "./browser-wire.mjs";
import { createBrowserControl } from "./browser-control.mjs";
import { createChromium } from "./chromium.mjs";
import { executorUid, readCredentials, requireRoot } from "./layout.mjs";

async function requestTakeover(reason) {
  const credentials = await readCredentials();
  if (!credentials) throw new Error("Sandbox enrollment unavailable");
  const endpoint = new URL("/internal/sandbox/takeover", credentials.api_url);
  if (
    endpoint.protocol !== "https:" &&
    (process.env.KIPIVO_SANDBOX_ALLOW_HOST_HTTP !== "1" ||
      !["host.docker.internal", "localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname))
  ) {
    throw new Error("The sandbox takeover endpoint must use HTTPS");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credentials.runner_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ reason }),
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new BrowserError("takeover_unavailable", "Could not request human help.");
}

const browser = createChromium();
const control = createBrowserControl(browser, requestTakeover);

async function listen(role) {
  const path = sockets[role];
  try {
    const info = await lstat(path);
    if (!info.isSocket() || info.uid !== 0) throw new Error("Invalid browser socket");
    await unlink(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const maximum = role === "admin" ? 6 : 1;
  let connections = 0;
  let executing = 0;
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {});
    if (connections >= maximum) {
      socket.destroy();
      return;
    }
    connections += 1;
    socket.setTimeout(15_000, () => socket.destroy());
    socket.once("close", () => {
      connections -= 1;
    });
    void (async () => {
      let response;
      try {
        const request = await readJson(socket, requestLimit);
        if (executing >= maximum) {
          throw new BrowserError("busy", "The browser is handling another request. Try again.");
        }
        executing += 1;
        try {
          response = { ok: true, result: await control(role, request, () => !socket.destroyed) };
        } finally {
          executing -= 1;
        }
      } catch (error) {
        response = failure(error);
      }
      socket.end(JSON.stringify(response));
    })();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  if (role === "agent") {
    await chown(path, 0, executorUid);
    await chmod(path, 0o660);
  } else {
    await chmod(path, 0o600);
  }
  return server;
}

const servers = [];
try {
  requireRoot();
  process.umask(0o077);
  const socketRoot = dirname(sockets.admin);
  await mkdir(socketRoot, { mode: 0o700, recursive: true });
  const info = await lstat(socketRoot);
  if (!info.isDirectory() || info.uid !== 0) throw new Error("Invalid browser socket directory");
  await chmod(socketRoot, 0o755);
  servers.push(await listen("admin"), await listen("agent"));
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      for (const server of servers) server.close();
      browser.close();
    });
  }
} catch {
  for (const server of servers) server.close();
  browser.close();
  console.error("Could not start the sandbox browser broker");
  process.exitCode = 1;
}
