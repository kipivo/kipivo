import { execFileSync } from "node:child_process";
import { openSync, closeSync, readSync } from "node:fs";
import { basename } from "node:path";

type Target = { platform: string; arch: string };

export function rustTriple(platform: string, arch: string) {
  if (platform === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  if (arch === "x64" || arch === "arm64") {
    const cpu = arch === "x64" ? "x86_64" : "aarch64";
    if (platform === "linux") return cpu + "-unknown-linux-gnu";
    if (platform === "darwin") return cpu + "-apple-darwin";
  }
  throw new Error("Supported targets are macOS arm64/x64, Linux glibc arm64/x64 and Windows x64");
}

// Each native archive is for one architecture. Running a helper successfully
// is insufficient on Macs that can transparently translate Intel executables.
export function verifyArchitecture(file: string, target: Target, { gui = false } = {}) {
  rustTriple(target.platform, target.arch);
  if (target.platform === "linux") return verifyLinuxExecutable(file, target.arch);
  if (target.platform === "win32") return verifyWindowsExecutable(file, gui);
  const arch = execFileSync("/usr/bin/lipo", ["-archs", file], { encoding: "utf8" }).trim();
  const expected = target.arch === "x64" ? "x86_64" : "arm64";
  if (arch !== expected) {
    throw new Error(`${basename(file)} requires Mach-O ${expected}, got ${arch}`);
  }
}

// Read only the DOS stub and the PE fields needed for AMD64, PE32+ and GUI.
function verifyWindowsExecutable(file: string, gui: boolean) {
  const fd = openSync(file, "r");
  const dos = Buffer.alloc(64),
    pe = Buffer.alloc(96);
  try {
    if (
      readSync(fd, dos, 0, dos.length, 0) !== dos.length ||
      dos.readUInt16LE() !== 0x5a4d ||
      readSync(fd, pe, 0, pe.length, dos.readUInt32LE(60)) !== pe.length ||
      pe.readUInt32LE() !== 0x4550 ||
      pe.readUInt16LE(4) !== 0x8664 ||
      pe.readUInt16LE(24) !== 0x20b ||
      (gui && pe.readUInt16LE(92) !== 2)
    ) {
      throw new Error(
        basename(file) + " requires a Windows x64 " + (gui ? "GUI " : "") + "executable",
      );
    }
  } finally {
    closeSync(fd);
  }
}

// Both Linux targets are 64-bit little-endian. Reject a build for the
// other CPU even on runners configured to emulate it transparently.
function verifyLinuxExecutable(file: string, arch: string) {
  const fd = openSync(file, "r");
  const header = Buffer.alloc(20);
  try {
    if (
      readSync(fd, header, 0, header.length, 0) !== header.length ||
      header.readUInt32BE(0) !== 0x7f454c46 ||
      header[4] !== 2 ||
      header[5] !== 1 ||
      ![2, 3].includes(header.readUInt16LE(16)) ||
      header.readUInt16LE(18) !== (arch === "arm64" ? 183 : 62)
    ) {
      throw new Error(basename(file) + " requires Linux ELF64 " + arch);
    }
  } finally {
    closeSync(fd);
  }
}

// A newer linker can add version requirements even for weak imports.
// Check the loader's version table in the actual release archive.
export function checkGlibcRequirements(table: string) {
  const names = Array.from(table.matchAll(/\bName:\s+(GLIBC_\S+)/g), (m) => m[1]);
  if (names.length === 0) throw new Error("Missing glibc version requirements");
  for (const name of names) {
    const match = /^GLIBC_2\.(\d+)(?:\.(\d+))?$/.exec(name!);
    if (!match || Number(match[1]) > 34 || (Number(match[1]) === 34 && Number(match[2] ?? 0) > 0)) {
      throw new Error(`Linux release requires ${name}, outside the glibc 2.34 baseline`);
    }
  }
}

export function verifyLinuxRelease(file: string) {
  checkGlibcRequirements(
    execFileSync("readelf", ["--version-info", "--wide", file], {
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
      timeout: 15_000,
    }),
  );
}
