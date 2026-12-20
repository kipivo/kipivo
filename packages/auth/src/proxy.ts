import { BlockList, isIP } from "node:net";
import { z } from "zod";

// Each hop overwrites this header. Only an explicitly trusted peer may supply it.
export const clientIpHeader = "x-real-ip";

export const trustedProxyIps = z
  .string()
  .trim()
  .transform((value) => (value === "none" ? [] : value.split(",").map((ip) => ip.trim())))
  .pipe(z.array(z.union([z.ipv4(), z.ipv6()])))
  .transform((addresses) => {
    const peers = new BlockList();
    for (const ip of addresses) peers.addAddress(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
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
