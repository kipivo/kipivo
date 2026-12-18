// Executed in a separate, short-lived worker. Only JSON crosses the VM boundary.
// Never evaluate extension code in Bun or resolve imports on the host.
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

export interface PluginRequest {
  source: string;
  tool?: string;
  callId?: string;
  args?: Record<string, unknown>;
}

// These helpers run inside QuickJS. Only the supported JSON Schema subset is
// accepted again by the Go catalog, regardless of how the schema was written.
const types = String.raw`
const optional = Symbol("optional");
const scalar =
  (type) =>
  (opts = {}) => ({ ...opts, type });
export const Type = {
  String: scalar("string"),
  Number: scalar("number"),
  Integer: scalar("integer"),
  Boolean: scalar("boolean"),
  Optional: (schema) => ({ ...schema, [optional]: true }),
  Array: (items, opts = {}) => ({ ...opts, type: "array", items }),
  Object: (properties, opts = {}) => {
    const required = Object.keys(properties).filter((key) => !properties[key][optional]);
    return {
      ...opts,
      type: "object",
      properties,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
    };
  },
  Literal: (value) => ({ type: typeof value, const: value }),
  Union: (items, opts = {}) => ({ ...opts, anyOf: items }),
};
`;
const strings = String.raw`
export function StringEnum(values, options = {}) {
  return { ...options, type: "string", enum: values };
}
`;

// Run the factory for discovery and again for each approved invocation. No
// session, model credentials, previous tool output or host callbacks are exposed.
const entry = String.raw`
(async () => {
  const input = JSON.parse(globalThis.input);
  delete globalThis.input;
  const definitions = new Map();
  const pi = Object.freeze({
    registerTool(tool) {
      if (
        !tool ||
        typeof tool.execute !== "function" ||
        definitions.has(tool.name) ||
        definitions.size >= 16
      )
        throw Error();
      definitions.set(tool.name, tool);
    },
  });
  const { default: factory } = await import("extension");
  await factory(pi);
  const tools = Array.from(definitions, ([name, tool]) => ({
    name,
    description: tool.description,
    schema: tool.parameters,
  }));
  if (!input.tool) return JSON.stringify({ tools });
  const selected = definitions.get(input.tool);
  const result = await selected.execute(
    input.callId,
    input.args,
    Object.freeze({ aborted: false }),
    undefined,
    Object.freeze({ hasUI: false }),
  );
  if (
    result?.isError ||
    !Array.isArray(result?.content) ||
    result.content.some((c) => c.type !== "text" || typeof c.text !== "string")
  )
    throw Error();
  return JSON.stringify({ tools, text: result.content.map((c) => c.text).join("\n") });
})();
`;

export async function runPlugin({ source, ...input }: PluginRequest): Promise<object> {
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  const deadline = performance.now() + 750;
  runtime.setInterruptHandler(() => performance.now() > deadline);
  runtime.setModuleLoader((name) => {
    switch (name) {
      case "extension":
        return source;
      case "typebox":
      case "@sinclair/typebox":
        return types;
      case "@earendil-works/pi-ai":
      case "@mariozechner/pi-ai":
        return strings;
      default:
        throw Error("Unsupported import");
    }
  });
  const vm = runtime.newContext();
  try {
    vm.newString(JSON.stringify(input)).consume((value) => vm.setProp(vm.global, "input", value));
    const execution = vm.evalCode(entry, "runner.js", { type: "global" });
    if (execution.error) {
      execution.error.dispose();
      throw Error("Plugin evaluation failed");
    }
    const task = execution.value;
    try {
      const pending = runtime.executePendingJobs(1024);
      if (pending.error) {
        pending.error.dispose();
        throw Error("Plugin job failed");
      }
      const state = vm.getPromiseState(task);
      if (state.type === "rejected") state.error.dispose();
      if (state.type !== "fulfilled") throw Error("Plugin did not finish");
      return state.value.consume((value) => {
        if (vm.typeof(value) !== "string") throw Error("Invalid result");
        const text = vm.getString(value);
        if (text.length > 256 * 1024) throw Error("Plugin result too large");
        return JSON.parse(text) as object;
      });
    } finally {
      task.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}
