import { readFile } from "node:fs/promises";
import { privateWrite } from "./layout.mjs";

const leaseFile = "/run/kipivo-fly-lease";
const maxLeaseMs = 5 * 60_000;

export async function renewFlyLease(until) {
  const expiry = Date.parse(until);
  if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + maxLeaseMs) {
    throw new Error("Invalid Fly guest lease");
  }
  await privateWrite(leaseFile, new Date(expiry).toISOString());
}

export async function currentFlyLease() {
  const value = await readFile(leaseFile, "utf8").catch(() => "");
  return Date.parse(value) || 0;
}
