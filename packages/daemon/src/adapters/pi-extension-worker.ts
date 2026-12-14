// Runs only as a short-lived child, without daemon credentials or project resources.
import { readFileSync, writeSync } from "node:fs";
import { resolve, isAbsolute, relative } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";

async function main() {
  const { root, call } = JSON.parse(readFileSync(0, "utf8"));
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const paths = (items: string[] = []) =>
    items.map((p) => {
      const path = resolve(root, p);
      const rel = relative(root, path);
      if (isAbsolute(rel) || rel.startsWith("..")) throw Error("Invalid Pi entry");
      return path;
    });
  const cwd = process.cwd(),
    agentDir = resolve(cwd, "agent");
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    additionalExtensionPaths: paths(manifest.pi?.extensions),
    additionalSkillPaths: paths(manifest.pi?.skills),
  });
  await loader.reload();
  const { session, extensionsResult } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: SessionManager.inMemory(cwd),
    noTools: "builtin",
    resourceLoader: loader,
  });
  try {
    if (extensionsResult.errors.length) throw Error("Extension initialization failed");
    await session.bindExtensions({});
    const tools = session.agent.state.tools;
    if (!call)
      return {
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description.slice(0, 400),
          inputSchema: JSON.stringify(t.parameters),
          readOnly: false,
        })),
        skills: loader
          .getSkills()
          .skills.filter((s) => !s.disableModelInvocation)
          .map((s) => ({
            name: s.name,
            description: s.description.slice(0, 400),
            body: readFileSync(s.filePath, "utf8").slice(0, 6000),
          })),
      };
    const tool = tools.find((t) => t.name === call.name);
    if (!tool || JSON.stringify(tool.parameters) !== call.schema) throw Error("Tool changed");
    const input = validateToolArguments(tool, {
      type: "toolCall",
      id: call.id,
      name: call.name,
      arguments: call.args,
    });
    if (JSON.stringify(input) !== JSON.stringify(call.args)) throw Error("Arguments changed");
    const runner = session.extensionRunner;
    const base = { toolName: tool.name, toolCallId: call.id, input };
    const before = await runner.emitToolCall({ ...base, type: "tool_call" });
    if (before?.block || JSON.stringify(input) !== JSON.stringify(call.args))
      throw Error("Blocked or changed by extension");
    const result = await tool.execute(call.id, input, AbortSignal.timeout(20000));
    const after = await runner.emitToolResult({
      ...base,
      type: "tool_result",
      content: result.content,
      details: result.details,
      isError: false,
    });
    return { content: after?.content ?? result.content, isError: after?.isError ?? false };
  } finally {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  }
}
main()
  .then((value) => {
    writeSync(1, JSON.stringify(value));
    process.exit(0);
  })
  .catch(() => process.exit(1));
