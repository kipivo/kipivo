import type { DesktopTarget } from "./target.js";

export const GoPurpose = Object.freeze({
  DEV: "dev",
  GENERATE: "generate",
  ICON: "icon",
  CHECK: "check",
  TEST: "test",
  RELEASE: "release",
  INSPECT: "inspect",
});

export type GoPurpose = (typeof GoPurpose)[keyof typeof GoPurpose];
type Policy = { commands: string[]; inherit: string[]; extra?: string[] };
type EnvOptions = { purpose?: GoPurpose; extra?: NodeJS.ProcessEnv; base?: NodeJS.ProcessEnv };

const baseKeys = [
  "PATH",
  "HOME",
  "TMPDIR",
  "SYSTEMROOT",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "PATHEXT",
  "ComSpec",
  "TEMP",
  "TMP",
  "WINDIR",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "GOPATH",
  "GOCACHE",
  "GOMODCACHE",
  "GOPROXY",
  "GOPRIVATE",
  "GOSUMDB",
  "GONOSUMDB",
  "GOVCS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

const devKeys = [
  ...baseKeys,
  "SHELL",
  "SSH_AUTH_SOCK",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "APP_URL",
  "ACP_BIN",
  "CODEX_BIN",
  "PI_BIN",
];

// A task selects its own UI, bundle, API fixture or generation path. An ambient
// selection could silently make a test exercise artifacts from another build.
const policy = new Map<GoPurpose, Policy>([
  [GoPurpose.DEV, { commands: ["run", "build"], inherit: [...devKeys, "WEB_SEARCH_ENABLED"] }],
  [GoPurpose.GENERATE, { commands: ["run"], inherit: baseKeys, extra: ["MYGO_GENERATE"] }],
  [GoPurpose.ICON, { commands: ["run"], inherit: baseKeys }],
  [GoPurpose.CHECK, { commands: ["vet", "test", "list", "build"], inherit: baseKeys }],
  [
    GoPurpose.TEST,
    {
      commands: ["test"],
      inherit: [...devKeys, "CI", "CFFIXED_USER_HOME", "TEST_CODEX", "TEST_PI", "UI_SHOTS"],
      extra: ["TEST_REFERENCE", "TEST_BUNDLE", "TEST_UI"],
    },
  ],
  [GoPurpose.RELEASE, { commands: ["build"], inherit: baseKeys }],
  [GoPurpose.INSPECT, { commands: ["env", "version"], inherit: baseKeys }],
]);

function policyFor(purpose: GoPurpose) {
  const rules = policy.get(purpose);
  if (!rules) throw new Error("Unsupported Go purpose: " + String(purpose));
  return rules;
}

export function assertGoCommand(purpose: GoPurpose, command: string) {
  if (!policyFor(purpose).commands.includes(command)) {
    throw new Error('Go subcommand "' + command + '" is not allowed for purpose "' + purpose + '"');
  }
}

export function buildToolchainEnv(
  target: DesktopTarget,
  { purpose = GoPurpose.CHECK, extra = {}, base = process.env }: EnvOptions = {},
): Readonly<NodeJS.ProcessEnv> {
  const rules = policyFor(purpose);
  if (!target?.go) throw new Error("A resolved desktop target is required");

  const env: NodeJS.ProcessEnv = {};
  for (const key of rules.inherit) {
    if (base[key] !== undefined) env[key] = base[key];
  }
  for (const [key, value] of Object.entries(extra)) {
    if (!rules.extra?.includes(key)) {
      throw new Error(`Go task ${purpose} cannot set ${key}`);
    }
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`Go task ${purpose} requires a non-empty path for ${key}`);
    }
    env[key] = value;
  }

  return Object.freeze({
    MYGO_GENERATE: "",
    ...env,
    // Empty variables alone fall back to values persisted by go env -w.
    GOENV: "off",
    GOWORK: "off",
    GOFLAGS: "",
    GOEXPERIMENT: "",
    GOTOOLCHAIN: "local",
    ...target.go,
  });
}
