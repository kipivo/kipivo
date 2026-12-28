import { rustTriple } from "../../../../scripts/workspace/binary.js";

export class UnsupportedTargetError extends Error {
  constructor(platform: string, arch: string) {
    super(
      platform === "linux"
        ? "Linux supports the Kipivo CLI only. Desktop builds require macOS or Windows."
        : `The desktop host requires macOS arm64/x64 or Windows x64 (got ${platform}/${arch})`,
    );
    this.name = "UnsupportedTargetError";
  }
}

export type DesktopTarget = ReturnType<typeof resolveDesktopTarget>;

export function resolveDesktopTarget(
  platform: string = process.platform,
  arch: string = process.arch,
) {
  if (platform === "win32" && arch === "x64") {
    return Object.freeze({
      platform,
      arch,
      go: Object.freeze({ CGO_ENABLED: "0", GOOS: "windows", GOARCH: "amd64", GOAMD64: "v1" }),
      rustTriple: rustTriple(platform, arch),
      zipTag: "Windows-x64",
    });
  }
  if (platform !== "darwin" || (arch !== "arm64" && arch !== "x64")) {
    throw new UnsupportedTargetError(platform, arch);
  }
  const goArch = arch === "x64" ? "amd64" : "arm64";
  const go = Object.freeze({
    CGO_ENABLED: "0",
    GOOS: "darwin",
    GOARCH: goArch,
    ...(arch === "x64" ? { GOAMD64: "v1" } : { GOARM64: "v8.0" }),
  });
  return Object.freeze({
    platform: "darwin",
    arch,
    go,
    machArch: arch === "x64" ? "x86_64" : "arm64",
    rustTriple: rustTriple(platform, arch),
    zipTag: "macOS-" + arch,
  });
}
