import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ServicePlatform = "darwin" | "linux" | "win32";

export interface DaemonServiceSpec {
  platform: ServicePlatform;
  unitPath: string;
  content: string;
  enableHint: string;
  disableHint: string;
}

export interface RenderDaemonServiceOptions {
  platform?: ServicePlatform;
  homeDir?: string;
  kipivoBinPath: string;
  stateDir: string;
  runnerBinaryPath?: string;
}

export function renderDaemonServiceSpec(options: RenderDaemonServiceOptions): DaemonServiceSpec {
  const platform: ServicePlatform =
    options.platform ??
    (process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux");
  const homeDir = options.homeDir ?? os.homedir();
  const serveArgs = [
    "serve",
    "--state-dir",
    options.stateDir,
    ...(options.runnerBinaryPath ? ["--runner-bin", options.runnerBinaryPath] : []),
  ];

  if (platform === "darwin") {
    const unitPath = path.join(homeDir, "Library", "LaunchAgents", "com.kipivo.daemon.plist");
    const logDir = path.join(options.stateDir, "logs");
    const argXml = [options.kipivoBinPath, ...serveArgs]
      .map((a) => `    <string>${escapeXml(a)}</string>`)
      .join("\n");
    const content = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key>",
      "  <string>com.kipivo.daemon</string>",
      "  <key>ProgramArguments</key>",
      "  <array>",
      argXml,
      "  </array>",
      "  <key>RunAtLoad</key>",
      "  <true/>",
      "  <key>KeepAlive</key>",
      "  <true/>",
      "  <key>StandardOutPath</key>",
      `  <string>${escapeXml(path.join(logDir, "daemon.out.log"))}</string>`,
      "  <key>StandardErrorPath</key>",
      `  <string>${escapeXml(path.join(logDir, "daemon.err.log"))}</string>`,
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    return {
      platform,
      unitPath,
      content,
      enableHint: `launchctl bootstrap gui/$(id -u) "${unitPath}"`,
      disableHint: `launchctl bootout gui/$(id -u) "${unitPath}"`,
    };
  }

  if (platform === "linux") {
    const unitPath = path.join(homeDir, ".config", "systemd", "user", "kipivo-daemon.service");
    const execStart = [options.kipivoBinPath, ...serveArgs].map(quoteSystemdArg).join(" ");
    const content = [
      "[Unit]",
      "Description=Kipivo Local Core Daemon",
      "After=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      `ExecStart=${execStart}`,
      "Restart=on-failure",
      "RestartSec=2",
      "UMask=0077",
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n");
    return {
      platform,
      unitPath,
      content,
      enableHint: "systemctl --user daemon-reload && systemctl --user enable --now kipivo-daemon",
      disableHint: "systemctl --user disable --now kipivo-daemon",
    };
  }

  const unitPath = path.join(options.stateDir, "kipivo-daemon-task.cmd");
  const cmdLine = `"${options.kipivoBinPath}" ${serveArgs.map((a) => `"${a}"`).join(" ")}`;
  return {
    platform,
    unitPath,
    content: `@echo off\r\n${cmdLine}\r\n`,
    enableHint: `schtasks /Create /TN "KipivoDaemon" /TR "${unitPath}" /SC ONLOGON /RL LIMITED /F`,
    disableHint: `schtasks /Delete /TN "KipivoDaemon" /F`,
  };
}

export function installDaemonServiceFile(options: RenderDaemonServiceOptions): DaemonServiceSpec {
  const spec = renderDaemonServiceSpec(options);
  fs.mkdirSync(path.dirname(spec.unitPath), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(options.stateDir, "logs"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(spec.unitPath, spec.content, { mode: 0o600 });
  return spec;
}

export function uninstallDaemonServiceFile(
  options: Pick<RenderDaemonServiceOptions, "platform" | "homeDir" | "stateDir">,
): { unitPath: string; removed: boolean } {
  const spec = renderDaemonServiceSpec({
    ...options,
    kipivoBinPath: "kipivo",
  });
  if (fs.existsSync(spec.unitPath)) {
    fs.rmSync(spec.unitPath, { force: true });
    return { unitPath: spec.unitPath, removed: true };
  }
  return { unitPath: spec.unitPath, removed: false };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function quoteSystemdArg(value: string): string {
  return /\s/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}
