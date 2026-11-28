import net from "node:net";
import { stdin, stdout } from "node:process";

export const requestLimit = 24 * 1024;
const responseLimit = 4 * 1024 * 1024;
const socketRoot = "/run/kipivo-browser";
export const sockets = { admin: `${socketRoot}/admin.sock`, agent: `${socketRoot}/agent.sock` };
export const width = 1280;
export const height = 800;
export const reasons = ["login", "captcha", "passkey", "payment"];

export class BrowserError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function failure(error) {
  const details =
    error instanceof BrowserError
      ? { code: error.code, message: error.message }
      : { code: "unavailable", message: "The browser is unavailable. Try again." };
  return { ok: false, error: details };
}

export async function readJson(input, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size > limit) throw new BrowserError("invalid_request", "JSON input is too large.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Send a fixed error instead of echoing sensitive input from the parser.
  }
  throw new BrowserError("invalid_request", "Expected a JSON object.");
}

export function invalidRequest() {
  return new BrowserError("invalid_request", "Invalid browser operation.");
}

const inside = (value, max) => Number.isInteger(value) && value >= 0 && value < max;
export const keys = {
  Enter: [13],
  Tab: [9],
  Escape: [27],
  Backspace: [8],
  Delete: [46],
  ArrowUp: [38],
  ArrowDown: [40],
  ArrowLeft: [37],
  ArrowRight: [39],
  Home: [36],
  End: [35],
  PageUp: [33],
  PageDown: [34],
  Space: [32],
  a: [65, "KeyA"],
};

export function browserInput(value, agent) {
  if (!value || typeof value !== "object") throw invalidRequest();
  switch (value.type) {
    case "click": {
      const { x, y, button = "left" } = value;
      if (inside(x, width) && inside(y, height) && button === "left") {
        return { type: "click", x, y };
      }
      break;
    }
    case "scroll": {
      const { x = width / 2, y = height / 2, deltaX = 0, deltaY } = value;
      if (
        inside(x, width) &&
        inside(y, height) &&
        Number.isFinite(deltaX) &&
        Number.isFinite(deltaY) &&
        Math.abs(deltaX) <= 2048 &&
        Math.abs(deltaY) <= 2048
      ) {
        return { type: "scroll", x, y, deltaX, deltaY };
      }
      break;
    }
    case "type":
    case "text":
      if (
        typeof value.text === "string" &&
        value.text.length > 0 &&
        value.text.length <= 2000 &&
        !value.text.includes("\0")
      ) {
        return { type: "type", text: value.text };
      }
      break;
    case "key": {
      const { ctrl = false, shift = false } = value;
      const key = value.key === " " ? "Space" : value.key;
      if (
        typeof key === "string" &&
        Object.hasOwn(keys, key) &&
        typeof ctrl === "boolean" &&
        typeof shift === "boolean" &&
        (ctrl ? key === "a" : key !== "a")
      ) {
        return { type: "key", key, ctrl, shift };
      }
      break;
    }
    case "navigate":
      if (agent && typeof value.url === "string" && value.url.length <= 2000) {
        try {
          const url = new URL(value.url);
          if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
            return { type: "navigate", url: url.href };
          }
        } catch {
          throw invalidRequest();
        }
      }
      break;
  }
  throw invalidRequest();
}

export async function runCli(role) {
  let output;
  try {
    if (role === "admin" && process.getuid() !== 0) {
      throw new BrowserError("forbidden", "Only the container administrator can use this tool.");
    }
    const request = await readJson(stdin, requestLimit);
    const socket = net.createConnection(sockets[role]);
    socket.setTimeout(20_000, () => socket.destroy());
    socket.on("connect", () => socket.end(JSON.stringify(request)));
    output = await readJson(socket, responseLimit);
  } catch (error) {
    output = failure(error);
  }
  stdout.write(`${JSON.stringify(output)}\n`);
}
