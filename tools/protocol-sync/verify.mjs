import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const runnerDistPath = path.join(repoRoot, "packages/protocol/dist/runner/index.js");

if (!fs.existsSync(runnerDistPath)) {
  console.error("Missing packages/protocol build output. Run `pnpm build` first.");
  process.exit(1);
}

const {
  CORE_TO_RUNNER_TYPES,
  CoreToRunnerMessageSchema,
  RunnerFrameSchema,
  RunnerRequestSchema,
  exportRunnerJsonSchemas,
  RUNNER_PROTOCOL_VERSION,
  RUNNER_TO_CORE_TYPES,
  RunnerToCoreMessageSchema,
} = await import(runnerDistPath);

const fixturePath = path.join(repoRoot, "packages/test-kit/fixtures/runner/messages.json");
const fixtures = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

assert.equal(
  fixtures.protocolVersion,
  RUNNER_PROTOCOL_VERSION,
  "Fixture protocolVersion must match RUNNER_PROTOCOL_VERSION",
);

for (const msg of fixtures.requests) assert.deepEqual(RunnerRequestSchema.parse(msg), msg);
for (const msg of fixtures.frames) assert.deepEqual(RunnerFrameSchema.parse(msg), msg);
for (const msg of fixtures.invalidCoreToRunner)
  assert.equal(CoreToRunnerMessageSchema.safeParse(msg).success, false);
const seenCoreTypes = new Set();
for (const msg of fixtures.coreToRunner) {
  const parsed = CoreToRunnerMessageSchema.parse(msg);
  seenCoreTypes.add(parsed.type);
}

const seenRunnerTypes = new Set();
for (const msg of fixtures.runnerToCore) {
  const parsed = RunnerToCoreMessageSchema.parse(msg);
  seenRunnerTypes.add(parsed.type);
}

for (const expectedType of CORE_TO_RUNNER_TYPES) {
  assert.ok(
    seenCoreTypes.has(expectedType),
    `Missing Golden Fixture for CoreToRunnerMessage type "${expectedType}"`,
  );
}

for (const expectedType of RUNNER_TO_CORE_TYPES) {
  assert.ok(
    seenRunnerTypes.has(expectedType),
    `Missing Golden Fixture for RunnerToCoreMessage type "${expectedType}"`,
  );
}

const schemas = exportRunnerJsonSchemas();
assert.ok(schemas.coreToRunner && typeof schemas.coreToRunner === "object");
assert.ok(schemas.runnerToCore && typeof schemas.runnerToCore === "object");

console.log(
  `Protocol sync verification passed (${seenCoreTypes.size} core->runner types, ${seenRunnerTypes.size} runner->core types).`,
);
