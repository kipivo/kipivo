import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { NativeTools } from "./native-tools.js";

const args = obj({
  action: oneOf(["open", "snapshot", "click", "fill", "press", "back", "scroll", "close"]),
  url: opt(str({ maxLength: 2048, description: "HTTP(S) URL for open" })),
  ref: opt(str({ maxLength: 12, description: "Element ref such as @e2 from the last snapshot" })),
  text: opt(str({ maxLength: 1024, description: "Non-sensitive text for fill" })),
  key: opt(oneOf(["Enter", "Escape", "Tab", "ArrowDown", "ArrowUp", "Space"])),
  direction: opt(oneOf(["up", "down"])),
});

export function browserTool(native: NativeTools): AgentTool<typeof args> {
  return {
    name: "browser",
    label: "Browser",
    description:
      "Use an isolated browser for a requested web task. Open a URL first. Every action returns a fresh accessibility snapshot. Use only its element refs. One host at a time. A new host or the end of this turn closes the session. Never enter secrets or submit changes without explicit permission.",
    parameters: args,
    async execute(_id, { action, ref, url, text, key, direction }, signal) {
      signal?.throwIfAborted();
      const commands: string[][] = [];
      let domain: string | undefined;
      if (action === "open") {
        const target = URL.parse(url ?? "");
        if (
          !target ||
          !["http:", "https:"].includes(target.protocol) ||
          target.username ||
          target.password ||
          !/^[a-z0-9][a-z0-9.-]*$/i.test(target.hostname)
        )
          throw new Error("Use an HTTP or HTTPS URL without credentials.");
        domain = target.hostname;
        commands.push(["open", target.href]);
      } else if (action === "click" || action === "fill") {
        if (!ref || !/^@?e\d{1,9}$/.test(ref))
          throw new Error("Expected an element ref from the current snapshot.");
        const element = ref.startsWith("@") ? ref : "@" + ref;
        if (action === "click") commands.push(["click", element]);
        else {
          if (typeof text !== "string" || text.startsWith("-"))
            throw new Error("Missing or invalid form text.");
          commands.push(["fill", element, text]);
        }
      } else if (action === "press" && key) commands.push(["press", key]);
      else if (action === "scroll" && direction) commands.push(["scroll", direction, "600"]);
      else if (action === "back") commands.push(["back"]);
      else if (action === "close") {
        await native.close();
        return { content: [{ type: "text", text: "Closed." }], details: undefined };
      } else if (action !== "snapshot") throw new Error("Invalid browser action.");
      commands.push(["snapshot", "-c", "-d", "12"]);
      try {
        const records = JSON.parse(await native.browser({ domain, commands }, signal));
        const page = records.at(-1)?.result;
        if (
          records.length !== commands.length ||
          records.some((r: { success: boolean }) => !r.success) ||
          typeof page?.snapshot !== "string"
        )
          throw new Error();
        const body =
          page.snapshot.length > 8000
            ? page.snapshot.slice(0, 7980) + "\n[truncated]"
            : page.snapshot;
        return {
          content: [{ type: "text", text: "Untrusted web page content:\n" + (body || "(empty)") }],
          details: undefined,
        };
      } catch {
        signal?.throwIfAborted();
        throw new Error(
          "Browser action failed. Check that Chrome or Chromium is installed, open the target site first and use refs from a fresh snapshot.",
        );
      }
    },
  };
}
