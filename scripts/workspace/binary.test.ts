import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { checkGlibcRequirements, verifyArchitecture } from "./binary.js";

test("release verification enforces the glibc floor on both Linux architectures", () => {
  const entry = (version: string) => `  0x0020: Name: ${version}  Flags: none  Version: 3\n`;
  const valid = entry("GCC_3.0") + entry("GLIBC_2.2.5") + entry("GLIBC_2.9") + entry("GLIBC_2.34");
  checkGlibcRequirements(valid);
  assert.throws(() => checkGlibcRequirements("no version information"), /Missing glibc/);
  for (const version of [
    "GLIBC_2.34.1",
    "GLIBC_2.35",
    "GLIBC_2.39",
    "GLIBC_3.0",
    "GLIBC_PRIVATE",
    "GLIBC_ABI_DT_RELR",
  ]) {
    assert.throws(() => checkGlibcRequirements(valid + entry(version)), /glibc 2.34 baseline/);
  }
});

test("Linux packaging requires an executable of the selected architecture", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-elf-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const exe = join(dir, "kipivo");
  const header = Buffer.alloc(20);
  header.writeUInt32BE(0x7f454c46);
  header[4] = 2;
  header[5] = 1;
  header.writeUInt16LE(3, 16);
  for (const [arch, machine, other] of [
    ["arm64", 183, "x64"],
    ["x64", 62, "arm64"],
  ] as const) {
    header.writeUInt16LE(machine, 18);
    await writeFile(exe, header);
    verifyArchitecture(exe, { platform: "linux", arch });
    assert.throws(() => verifyArchitecture(exe, { platform: "linux", arch: other }), /ELF64/);
  }
  await writeFile(exe, header.subarray(0, 18));
  assert.throws(() => verifyArchitecture(exe, { platform: "linux", arch: "x64" }), /ELF64/);
});
