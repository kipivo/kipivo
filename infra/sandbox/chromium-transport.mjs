import { spawn } from "node:child_process";
import { browserHome, childEnv } from "./layout.mjs";

const maxMessage = 4 * 1024 * 1024;
const commandTimeout = 4500;

export function openChrome() {
  // Chromium reads CDP on fd 3 and writes on fd 4. Neither the executor nor the
  // browser has a DevTools socket path or network address to connect to.
  const child = spawn(
    "/usr/sbin/gosu",
    [
      "kipivo-browser",
      "/usr/bin/chromium-headless-shell",
      "--no-sandbox",
      "--remote-debugging-pipe",
      `--user-data-dir=${browserHome}/profile`,
      "--disable-background-networking",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    {
      cwd: browserHome,
      env: { ...childEnv, HOME: browserHome, USER: "kipivo-browser" },
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    },
  );
  const writer = child.stdio[3];
  const reader = child.stdio[4];
  const awaiting = new Map();
  const listeners = new Set();
  let current = [];
  let size = 0;
  let id = 0;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    writer.destroy();
    reader.destroy();
    child.kill("SIGTERM");
    for (const { reject } of awaiting.values()) reject(new Error("Chromium disconnected"));
    awaiting.clear();
    listeners.clear();
  }

  function parse(chunk) {
    let start = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] !== 0) continue;
      const part = chunk.subarray(start, i);
      if (part.length) current.push(part);
      size += part.length;
      if (size > maxMessage) throw new Error("Oversized Chromium message");
      const message = JSON.parse(Buffer.concat(current, size).toString("utf8"));
      current = [];
      size = 0;
      start = i + 1;
      if (message.id === undefined) {
        for (const listener of listeners) listener(message);
      } else {
        const waiter = awaiting.get(message.id);
        awaiting.delete(message.id);
        if (message.error) waiter?.reject(new Error("Chromium rejected the operation"));
        else waiter?.resolve(message.result ?? {});
      }
    }
    const tail = chunk.subarray(start);
    if (tail.length) current.push(tail);
    size += tail.length;
    if (size > maxMessage) throw new Error("Oversized Chromium message");
  }

  child.on("error", close);
  child.on("exit", close);
  reader.on("end", close);
  reader.on("error", close);
  writer.on("error", close);
  reader.on("data", (chunk) => {
    try {
      parse(chunk);
    } catch {
      close();
    }
  });

  return {
    call(method, params = {}, sessionId) {
      if (closed) return Promise.reject(new Error("Chromium disconnected"));
      const sequence = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          // Stop Chromium so an operation which never answered cannot execute later
          // after a human lease has been granted or a different writer has taken over.
          close();
        }, commandTimeout);
        awaiting.set(sequence, {
          resolve(value) {
            clearTimeout(timer);
            resolve(value);
          },
          reject(error) {
            clearTimeout(timer);
            reject(error);
          },
        });
        writer.write(`${JSON.stringify({ id: sequence, method, params, sessionId })}\0`);
      });
    },
    onEvent(listener) {
      listeners.add(listener);
    },
    close,
    get closed() {
      return closed;
    },
  };
}
