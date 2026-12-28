import { type BlockList, isIP } from "node:net";
export { trustedProxyIps } from "@kipivo/config/proxy";

// Each hop overwrites this header. Only an explicitly trusted peer may supply it.
export const clientIpHeader = "x-real-ip";

// Nitro exposes the directly connected peer on request.ip.
export function clientIp(request: Request & { ip?: string }, trustedPeers: BlockList) {
  const peer = request.ip;
  if (!peer || !isIP(peer)) return;
  if (!trustedPeers.check(peer, isIP(peer) === 6 ? "ipv6" : "ipv4")) return peer;
  const forwarded = request.headers.get(clientIpHeader);
  return forwarded && isIP(forwarded) ? forwarded : peer;
}
