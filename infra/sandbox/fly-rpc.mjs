#!/usr/local/bin/node
import { spawn } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { stdin } from "node:process";
import { readJson } from "./browser-wire.mjs";
import { renewFlyLease } from "./fly-lease.mjs";
import { childEnv, requireRoot } from "./layout.mjs";

const keyPath = "/run/kipivo-fly-key";
const label = Buffer.from("kipivo-fly-rpc-v1");

async function loadKey() {
  try {
    return createPrivateKey(await readFile(keyPath));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const { privateKey } = generateKeyPairSync("x25519");
    try {
      await writeFile(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), {
        mode: 0o600,
        flag: "wx",
      });
      return privateKey;
    } catch (writeError) {
      if (writeError.code !== "EEXIST") throw writeError;
      return createPrivateKey(await readFile(keyPath));
    }
  }
}

const helpers = {
  configure: "/usr/local/bin/kipivo-sandbox-configure",
  prepare: "/usr/local/bin/kipivo-sandbox-prepare",
  browser: "/usr/local/bin/kipivo-browser-admin",
};

async function helper(op, data) {
  if (!Object.hasOwn(helpers, op)) throw new Error("Unsupported Fly guest operation");
  const subprocess = spawn(helpers[op], [], { stdio: ["pipe", "pipe", "ignore"], env: childEnv });
  const result = new Promise((resolve, reject) => {
    subprocess.once("error", reject);
    subprocess.once("close", resolve);
    subprocess.stdin.once("error", reject);
  });
  subprocess.stdin.end(JSON.stringify(data));
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of subprocess.stdout) {
      total += chunk.length;
      if (total > 2_200_000) throw new Error("Fly guest response too large");
      chunks.push(chunk);
    }
    if ((await result) !== 0) throw new Error("Fly guest operation failed");
    const output = Buffer.concat(chunks).toString("utf8").trim();
    return op === "browser" ? JSON.parse(output) : output || null;
  } finally {
    if (subprocess.exitCode === null) subprocess.kill("SIGKILL");
  }
}

async function openMessage(privateKey) {
  const { key, iv, tag, data, requestId } = await readJson(stdin, 48_000);
  if (typeof requestId !== "string" || !/^[a-f0-9]{32}$/.test(requestId))
    throw new Error("Invalid Fly request");
  const otherKey = createPublicKey({
    key: Buffer.from(key, "base64url"),
    type: "spki",
    format: "der",
  });
  if (otherKey.asymmetricKeyType !== "x25519") throw new Error("Invalid Fly key");
  const shared = diffieHellman({ privateKey, publicKey: otherKey });
  const derive = (direction) =>
    Buffer.from(hkdfSync("sha256", shared, label, `${requestId}:${direction}`, 32));
  const decipher = createDecipheriv(
    "aes-256-gcm",
    derive("request"),
    Buffer.from(iv, "base64url"),
    { authTagLength: 16 },
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const payload = JSON.parse(
    Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString(
      "utf8",
    ),
  );
  let value = null;
  if (payload.op === "configure") {
    const { leaseUntil, ...credentials } = payload.data;
    value = await helper(payload.op, credentials);
    await renewFlyLease(leaseUntil);
  } else if (payload.op === "renew") {
    await renewFlyLease(payload.data.leaseUntil);
  } else {
    value = await helper(payload.op, payload.data);
  }
  const responseIv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive("response"), responseIv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ value }), "utf8"),
    cipher.final(),
  ]);
  return {
    iv: responseIv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    data: encrypted.toString("base64url"),
  };
}

try {
  requireRoot();
  const privateKey = await loadKey();
  const output =
    basename(process.argv[1]) === "kipivo-fly-key"
      ? createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64url")
      : await openMessage(privateKey);
  console.log(JSON.stringify(output));
} catch {
  console.error("Fly guest operation failed");
  process.exitCode = 1;
}
