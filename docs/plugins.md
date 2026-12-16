# Pi tool plugins

Kipivo accepts a subset of the [Pi extension API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md). Use a tool plugin for computation on JSON input, such as validating a record or transforming text. Use a skill for reusable instructions. For a tool that needs host access, configure a trusted MCP server separately.

## Try the example

Open **设置 → 插件**, choose a Bot and click **试用文本统计示例**. Select **检查插件**, review the code and expand each tool to inspect its schema. Click **确认安装**, then **启用**. Start a chat with a tool-capable model and ask it to use `text_stats` to count the characters in `Kipivo🦉`. Approve the call. The expected result is 7 Unicode code points.

To build your own plugin, paste the following into **粘贴源码** or save it as `text-stats.ts` and choose **导入插件**.

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "text_stats",
    label: "Text statistics",
    description: "Count Unicode code points, including whitespace.",
    parameters: Type.Object({ text: Type.String() }),
    async execute(_id, { text }) {
      const count = Array.from(text).length;
      return { content: [{ type: "text", text: String(count) }], details: { count } };
    },
  });
}
```

### Test offline

The CLI reads only the specified plugin file and the JSON arguments supplied on stdin. These commands work without a model, a desktop session or an installed plugin. Run from the repository root.

```sh
bun run build:cli
./dist/kipivo plugin inspect ./text-stats.ts
printf '%s\n' '{"text":"Kipivo🦉"}' | ./dist/kipivo plugin test ./text-stats.ts text_stats
```

The last command prints `{"text":"7"}`. With a running desktop daemon, `./dist/kipivo daemon plugins -bot BOT_ID` lists the installed catalog and activation state for a Bot.

## Supported contract

- Use one UTF-8 `.ts` or `.js` module up to 128 KiB. Export a default factory that calls `pi.registerTool()` for 1–16 tools. Use `import type` for erased types. Tool names start with an ASCII letter and allow letters, digits, hyphens and underscores up to 48 characters. Each tool needs a nonempty description, an object parameter schema and an `execute` function.
- Supply plain JSON Schema or import `Type` from `typebox` or `@sinclair/typebox`. Built-in helpers cover `Object`, `Array`, `Optional`, `String`, `Number`, `Integer`, `Boolean`, `Literal` and `Union`. `StringEnum` is available from `@earendil-works/pi-ai` and `@mariozechner/pi-ai`. Each schema is limited to 8 KiB and eight nested levels. References, regex patterns and custom schema keywords are rejected.
- The signature is `execute(callId, args, signal, onUpdate, ctx)`. The signal has `aborted: false`, `onUpdate` is undefined and `ctx.hasUI` is false. Cancellation stops the process. The function may return a result or a promise. Only text blocks in `content` are returned to the model. Arguments and combined output each have a 32 KiB limit.
- Every check, installation and invocation runs the factory afresh. Keep tool definitions deterministic. The [QuickJS VM](https://github.com/justjake/quickjs-emscripten) gets a 16 MiB heap limit, a 750 ms execution budget and up to 1,024 pending jobs. Go limits the whole worker operation to 15 seconds including startup. The guest has no file, shell, network, environment, UI, persistent state, arbitrary npm import or event hook APIs.

## Review and revocation

The active account's SQLite database holds the source, catalog and per-Bot activation records. Check the source and tool descriptions before enabling a plugin. Descriptions, schemas and results can influence the model. Keep secrets out of them. The model receives enabled tool definitions, and approved results can appear in conversation history.

An interactive approval covers one invocation or one tool for the current run. Scheduled tasks and detached daemon runs cannot reuse that approval and will block if they request an unapproved tool. Disabling a plugin invalidates pending calls for the selected Bot. Re-enabling creates fresh tool identities. **查看源码** opens an editable copy. Installing a changed version disables the plugin for every Bot in the profile. **卸载** removes it from the entire profile.
