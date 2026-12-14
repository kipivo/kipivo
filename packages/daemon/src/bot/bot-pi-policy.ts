import { createHash } from "node:crypto";
import { computeApprovalDigest, McpToolBridge, PolicyEngine, redactSecrets } from "@kipivo/core";
import { botMcpEligible, type PiSource, type PiActivity } from "@kipivo/protocol/domain";
import { ensure } from "../shared/text-safety.js";
import { z } from "zod";

const hash = { sha256Hex: (value: string) => createHash("sha256").update(value).digest("hex") };
const scalar = z.union([z.string().max(2048), z.number(), z.boolean(), z.null()]);
export function publicPage(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
      /\.(?:local|internal|localhost|lan|home|arpa)$/i.test(url.hostname) ||
      /(?:token|password|key|session|secret|signature|auth)/i.test(url.search)
    )
      return;
    return url;
  } catch {
    return;
  }
}
export function sources(text: string) {
  const urls = new Set<string>();
  for (const [raw] of text.matchAll(/https:\/\/[^\s<>"'）)\]}]+/g)) {
    const url = publicPage(raw);
    if (url && url.origin.length + url.pathname.length <= 512) urls.add(url.origin + url.pathname);
    if (urls.size === 6) break;
  }
  return [...urls];
}
export function policyFor(
  source: PiSource,
  event: PiActivity,
  { raw, scheduled }: { raw: unknown; scheduled: boolean },
) {
  const args = z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/), scalar).parse(raw);
  const review = JSON.stringify(args);
  ensure(review.length <= 8192 && redactSecrets(review) === review);
  const web = source.kind === "web";
  const tool = source.tools.find((t) => t.name === event.tool);
  ensure(
    tool && botMcpEligible({ ...tool, readOnly: source.kind === "extension" || tool.readOnly }),
  );
  for (const [key, value] of Object.entries(args)) {
    ensure(
      !/password|token|secret|api_?key|auth|credential|argv|command|shell|script|^args$|path|file|dir|root|target|^constructor$/i.test(
        key,
      ),
    );
    if (typeof value !== "string") continue;
    ensure(!/[\p{Cc}\p{Cf}]|(?:^|[\\/])\.\.(?:[\\/]|$)|^(?:~|[\\/])/u.test(value));
    if (web && key === "url") ensure(publicPage(value));
    else ensure(!/^[a-z]+:|-----BEGIN|(?:password|token|secret|api[_-]?key)\s*[:=]/i.test(value));
  }
  if (web) {
    const value = event.tool === "web_search" ? args.query : args.url;
    ensure(
      Object.keys(args).length === 1 &&
        typeof value === "string" &&
        value.trim() &&
        value.length <= 512,
    );
  }
  const bridge = new McpToolBridge();
  bridge.registerServer({
    serverId: source.key,
    transport: "runner_stdio",
    endpoint: source.revision,
    readOnlyByDefault: web && scheduled,
  });
  bridge.registerTool({
    serverId: source.key,
    toolName: tool.name,
    description: tool.description,
    readOnly: tool.readOnly,
  });
  const decision = bridge.evaluateInvocation({
    policy: new PolicyEngine(),
    hash,
    runId: event.requestId,
    arguments: args,
    serverId: source.key,
    toolName: tool.name,
  });
  const digest = computeApprovalDigest(hash, decision.actionKind, {
    ...event,
    digest: undefined,
    status: undefined,
    revision: source.revision,
    request: decision.digest,
  });
  return {
    args,
    digest,
    review,
    tool,
    allowed:
      decision.policy.effect !== "deny" && (!scheduled || decision.policy.effect === "allow"),
  };
}
