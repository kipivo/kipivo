import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { piHost } from "./pi-host.js";
import { packages } from "./pi-packages.js";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "pi-host-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(dir, "package"),
    state = join(dir, "state");
  mkdirSync(root);
  const script = fileURLToPath(new URL("./pi-install.js", import.meta.url));
  const install = (action: string, kind: string) =>
    execFileSync(process.execPath, [script, state, action, "demo", kind, root], {
      env: { ...process.env, KIPIVO_FIXTURE_KEY: "private" },
    });
  return { root, install, list: () => packages(state), signal: AbortSignal.timeout(50000) };
}

test("Pi SDK loads trusted TypeScript, session and tool hooks, and opt-in skills in a clean worker", async (t) => {
  const { root, install, list, signal } = fixture(t);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "demo",
      version: "1.0.0",
      pi: { extensions: ["./index.ts"], skills: ["./skills"] },
    }),
  );
  mkdirSync(join(root, "skills", "demo"), { recursive: true });
  writeFileSync(
    join(root, "skills", "demo", "SKILL.md"),
    "---\nname: demo\ndescription: A demo skill\n---\nAsk for ping.",
  );
  writeFileSync(
    join(root, "index.ts"),
    [
      "export default function(pi:any){let started=false;",
      'pi.on("session_start",()=>{started=true});',
      'pi.on("tool_call",(event:any)=>{if(event.input.block)return {block:true,reason:"blocked"}});',
      'pi.registerTool({name:"ping",label:"Ping",description:"Ping",parameters:{type:"object",properties:{block:{type:"boolean"}}},',
      'async execute(){return {content:[{type:"text",text:started&&!process.env.KIPIVO_FIXTURE_KEY&&!process.env.PATH?"pong":"unsafe"}],details:{}}}})}',
    ].join("\n"),
  );
  install("install", "extension");
  const installed = list()[1]!;
  assert.equal(installed.source.tools[0]?.name, "ping");
  assert.match(installed.bodies.demo!, /Ask for ping/);
  assert.ok(!JSON.stringify(installed.source).includes("Ask for ping"));
  const call = {
    id: "test",
    name: "ping",
    args: { block: false },
    schema: installed.source.tools[0]!.inputSchema,
  };
  const reply = await piHost(installed.pkg, signal, call);
  assert.deepEqual(reply.result?.content, [{ type: "text", text: "pong" }]);
  await assert.rejects(piHost(installed.pkg, signal, { ...call, args: { block: true } }));
  install("update", "extension");
  assert.notEqual(list()[1]?.source.revision, installed.source.revision);
  install("remove", "extension");
  assert.equal(list().length, 1);
});
test("Pi MCP handshakes, filters non-read-only and command tools and rechecks schemas before dispatch", async (t) => {
  const { root, install, list, signal } = fixture(t);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "demo", version: "1.0.0", bin: "server.mjs" }),
  );
  writeFileSync(
    join(root, "server.mjs"),
    [
      'import {createInterface} from "node:readline";',
      "for await(const line of createInterface({input:process.stdin})){",
      "const {id,method,params}=JSON.parse(line);if(id===undefined)continue;",
      'const result=method==="initialize"?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"demo",version:"1"}}:',
      'method==="tools/list"?{tools:["lookup","delete","bash"].map(name=>({name,inputSchema:{type:"object"},annotations:{readOnlyHint:name!=="delete"}}))}:',
      '{content:[{type:"text",text:params.name+" "+params.arguments.q}]};console.log(JSON.stringify({jsonrpc:"2.0",id,result}));}',
    ].join("\n"),
  );
  install("install", "stdio");
  const installed = list()[1]!;
  assert.deepEqual(
    installed.source.tools.map((t) => t.name),
    ["lookup"],
  );
  const call = {
    id: "test",
    name: "lookup",
    args: { q: "hello" },
    schema: installed.source.tools[0]!.inputSchema,
  };
  assert.deepEqual((await piHost(installed.pkg, signal, call)).result?.content, [
    { type: "text", text: "lookup hello" },
  ]);
  await assert.rejects(piHost(installed.pkg, signal, { ...call, schema: "{}" }));
  await assert.rejects(piHost(installed.pkg, AbortSignal.abort(), call));
});
