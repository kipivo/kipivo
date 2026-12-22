import { BlockList, isIP } from "node:net";
import { z } from "zod";

// Each hop overwrites this header. Only an explicitly trusted peer may supply it.
export const clientIpHeader = "x-real-ip";

type ProxyEntry =
  | { kind: "address"; address: string; family: "ipv4" | "ipv6" }
  | { kind: "subnet"; address: string; prefix: number; family: "ipv4" | "ipv6" };

function parseProxyEntry(raw: string): ProxyEntry | null {
  const slash = raw.indexOf("/");
  if (slash === -1) {
    const version = isIP(raw);
    if (version !== 4 && version !== 6) return null;
    return { kind: "address", address: raw, family: version === 6 ? "ipv6" : "ipv4" };
  }
  const address = raw.slice(0, slash);
  const prefixText = raw.slice(slash + 1);
  if (!/^\d+$/.test(prefixText)) return null;
  const version = isIP(address);
  if (version !== 4 && version !== 6) return null;
  const maxPrefix = version === 6 ? 128 : 32;
  const prefix = Number(prefixText);
  if (prefix < 1 || prefix > maxPrefix) return null;
  return { kind: "subnet", address, prefix, family: version === 6 ? "ipv6" : "ipv4" };
}

export const trustedProxyIps = z
  .string()
  .trim()
  .transform((value) => (value === "none" ? [] : value.split(",").map((ip) => ip.trim())))
  .superRefine((entries, ctx) => {
    for (const entry of entries) {
      if (!parseProxyEntry(entry)) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid trusted proxy IP or CIDR: "${entry}"`,
        });
      }
    }
  })
  .transform((entries) => {
    const peers = new BlockList();
    for (const raw of entries) {
      const parsed = parseProxyEntry(raw)!;
      if (parsed.kind === "address") {
        peers.addAddress(parsed.address, parsed.family);
      } else {
        peers.addSubnet(parsed.address, parsed.prefix, parsed.family);
      }
    }
    return peers;
  });

// Nitro's Node adapter exposes the connected peer on request.ip.
export function clientIp(request: Request & { ip?: string }, trustedPeers: BlockList) {
  const peer = request.ip;
  if (!peer || !isIP(peer)) return;
  if (!trustedPeers.check(peer, isIP(peer) === 6 ? "ipv6" : "ipv4")) return peer;
  const forwarded = request.headers.get(clientIpHeader);
  return forwarded && isIP(forwarded) ? forwarded : peer;
}
