export type DesktopIconChannel = "dev" | "beta" | "release";

export interface ResolveDesktopIconChannelOptions {
  debug: boolean;
  version: string;
  overrideChannel?: string;
}

export interface BuildTauriCliArgsOptions {
  version: string;
  bundleIcons: readonly string[];
  overrideChannel?: string;
}

export interface TauriIconPlan {
  subcommand: "dev" | "build";
  subcommandIndex: number;
  channel: DesktopIconChannel;
  sourceIcon: string;
  bundleIcons: string[];
  generatedIconsDir?: string;
}

export function parseDesktopIconChannel(value?: string): DesktopIconChannel | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "dev" || normalized === "beta" || normalized === "release") {
    return normalized;
  }
  return undefined;
}

export function resolveDesktopIconChannel({
  debug,
  version,
  overrideChannel,
}: ResolveDesktopIconChannelOptions): DesktopIconChannel {
  const explicit = parseDesktopIconChannel(overrideChannel);
  if (explicit) return explicit;
  if (debug) return "dev";
  if (version.includes("-")) return "beta";
  return "release";
}

export function desktopIconRelativePath(channel: DesktopIconChannel): string {
  switch (channel) {
    case "dev":
      return "icons/icon-dev.png";
    case "beta":
      return "icons/icon-beta.png";
    case "release":
      return "icons/icon.png";
  }
}

export function hasPreparedBundleIcons(bundleIcons: readonly string[]): boolean {
  return bundleIcons.some((icon) => icon.endsWith(".icns") || icon.endsWith(".ico"));
}

export function resolveTauriIconPlan(
  args: readonly string[],
  { version, bundleIcons, overrideChannel }: BuildTauriCliArgsOptions,
): TauriIconPlan | null {
  const passthroughIndex = args.indexOf("--");
  const cliArgs = passthroughIndex === -1 ? args : args.slice(0, passthroughIndex);
  const subcommandIndex = cliArgs.findIndex((arg) => !arg.startsWith("-"));
  if (subcommandIndex === -1) return null;

  const subcommand = cliArgs[subcommandIndex];
  if (subcommand !== "dev" && subcommand !== "build") return null;
  if (cliArgs.includes("--help") || cliArgs.includes("-h")) return null;
  if (hasPreparedBundleIcons(bundleIcons)) return null;

  const subcommandArgs = cliArgs.slice(subcommandIndex + 1);
  const debug =
    subcommand === "dev" || subcommandArgs.includes("--debug") || subcommandArgs.includes("-d");
  const channel = resolveDesktopIconChannel({ debug, version, overrideChannel });
  const sourceIcon = desktopIconRelativePath(channel);

  if (subcommand === "dev") {
    if (channel === "release") return null;
    return {
      subcommand,
      subcommandIndex,
      channel,
      sourceIcon,
      bundleIcons: [sourceIcon],
    };
  }

  const generatedIconsDir = `target/icons/${channel}`;
  return {
    subcommand,
    subcommandIndex,
    channel,
    sourceIcon,
    generatedIconsDir,
    bundleIcons: [
      `${generatedIconsDir}/icon.png`,
      `${generatedIconsDir}/icon.icns`,
      `${generatedIconsDir}/icon.ico`,
    ],
  };
}

export function buildTauriCliArgs(
  args: readonly string[],
  options: BuildTauriCliArgsOptions,
): string[] {
  const plan = resolveTauriIconPlan(args, options);
  if (!plan) return [...args];

  const iconConfig = JSON.stringify({
    bundle: {
      icon: plan.bundleIcons,
    },
  });

  return [
    ...args.slice(0, plan.subcommandIndex + 1),
    "--config",
    iconConfig,
    ...args.slice(plan.subcommandIndex + 1),
  ];
}
