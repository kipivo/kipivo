import assert from "node:assert/strict";
import { test } from "vitest";
import { clientIp, trustedProxyIps } from "./proxy.js";

const peers = trustedProxyIps.parse("192.0.2.1, 2001:db8::1");

function address(ip: string | undefined, forwarded = "198.51.100.2") {
  const request = new Request("https://app.example.test", {
    headers: { "x-real-ip": forwarded, "x-forwarded-for": "192.0.2.99" },
  });
  return clientIp(Object.assign(request, { ip }), peers);
}

test("a direct connection supplies its own address even with forwarding headers", () => {
  assert.equal(address("192.0.2.2"), "192.0.2.2");
  assert.equal(address("2001:db8::2"), "2001:db8::2");
  assert.equal(address(undefined), undefined);
  assert.equal(address("unknown"), undefined);
});

test("only a listed proxy can supply a single client address", () => {
  for (const peer of ["192.0.2.1", "::ffff:192.0.2.1", "2001:db8::1"]) {
    assert.equal(address(peer), "198.51.100.2");
    assert.equal(address(peer, "2001:db8::3"), "2001:db8::3");
    for (const bad of ["", "unknown", "192.0.2.5, 192.0.2.6", "192.0.2.5:80"]) {
      assert.equal(address(peer, bad), peer);
    }
  }
  for (const invalid of [
    "*",
    "0.0.0.0/0",
    "::/0",
    "192.0.2.0/33",
    "2001:db8::/129",
    "192.0.2.1,no-such-host",
  ]) {
    assert.throws(() => trustedProxyIps.parse(invalid));
  }
});

test("non-zero IPv4 and IPv6 CIDR subnets can be trusted as proxy peers", () => {
  const cidrPeers = trustedProxyIps.parse("100.64.0.0/10, fd12::/16");
  const forward = (ip: string) =>
    clientIp(
      Object.assign(
        new Request("https://app.example.test", { headers: { "x-real-ip": "198.51.100.9" } }),
        { ip },
      ),
      cidrPeers,
    );
  assert.equal(forward("100.64.12.34"), "198.51.100.9");
  assert.equal(forward("::ffff:100.64.12.34"), "198.51.100.9");
  assert.equal(forward("fd12:1234::5"), "198.51.100.9");
  assert.equal(forward("192.0.2.50"), "192.0.2.50");
  assert.equal(forward("fd13::1"), "fd13::1");
});
