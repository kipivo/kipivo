// Offline desktop upgrade. Only replace an installed, signed app with the same
// publisher and bundle ID. Never write to an account's live SQLite directory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const current = "/Applications/Kipivo.app";
const run = (bin, args) =>
  execFileSync(bin, args, {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME },
  });
export function swap(old, next, keep, verify) {
  if (existsSync(keep) || !lstatSync(old).isDirectory() || !lstatSync(next).isDirectory())
    throw Error("Unexpected app layout");
  renameSync(old, keep);
  try {
    renameSync(next, old);
    verify(old);
  } catch (error) {
    if (!existsSync(next) && existsSync(old)) renameSync(old, next);
    renameSync(keep, old);
    throw error;
  }
}
function signed(app, team) {
  if (!/^[A-Z0-9]{10}$/.test(team) || !lstatSync(app).isDirectory())
    throw Error("Invalid app or team");
  run("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    "-R",
    `anchor apple generic and identifier "dev.kipivo.desktop" and certificate leaf[subject.OU] = "${team}"`,
    app,
  ]);
  run("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
  run("/usr/bin/xcrun", ["stapler", "validate", app]);
}
function stopped() {
  if (
    run("/bin/ps", ["-axo", "comm"])
      .split("\n")
      .some((x) => x.trim().startsWith(current + "/"))
  )
    throw Error("Quit Kipivo and its local service before changing versions");
}
export function checkSnapshot(file) {
  if (!lstatSync(file).isFile()) throw Error("Expected a database snapshot");
  const manifest = JSON.parse(readFileSync(join(dirname(file), "backup-manifest.json"), "utf8"));
  if (
    manifest.formatVersion !== 1 ||
    manifest.backupFileName !== "core.db" ||
    manifest.dbSha256 !== createHash("sha256").update(readFileSync(file)).digest("hex")
  )
    throw Error("Invalid backup manifest or checksum");
}
function main() {
  const {
    values: { app, team, backup, apply },
  } = parseArgs({
    options: {
      app: { type: "string" },
      team: { type: "string" },
      backup: { type: "string" },
      apply: { type: "boolean" },
    },
  });
  if (process.platform !== "darwin" || !app || !team || !backup || resolve(app) === current)
    throw Error(
      "Usage: node tools/packaging/update-macos.mjs --app /path/to/Kipivo.app --team TEAM_ID --backup /path/to/backup/core.db [--apply]",
    );
  stopped();
  signed(current, team);
  signed(resolve(app), team);
  checkSnapshot(backup);
  const stage = mkdtempSync("/Applications/.kipivo-stage-");
  const candidate = join(stage, "Kipivo.app");
  const previous = join(stage, "Previous.app");
  try {
    run("/usr/bin/ditto", [resolve(app), candidate]);
    signed(candidate, team);
    const cli = join(candidate, "Contents/Resources/cli");
    const node = join(candidate, "Contents/MacOS/node");
    run(node, [join(cli, "dist/index.js"), "--help"]);
    const storage = pathToFileURL(join(cli, "node_modules/@kipivo/storage/dist/index.js")).href;
    run(node, [
      "--input-type=module",
      "-e",
      "const {verifyBackupSnapshot}=await import(process.argv[1]);if(!verifyBackupSnapshot(process.argv[2]).ok)throw Error('Backup is corrupt or incompatible with this version');",
      storage,
      resolve(backup),
    ]);
    if (!apply) {
      console.log("Publisher, notarization, CLI and backup verified. No changes made.");
      return;
    }
    stopped();
    swap(current, candidate, previous, (installed) => signed(installed, team));
    console.log(
      "Installed. For rollback pass --app",
      previous,
      "with a verified compatible snapshot.",
    );
  } finally {
    // Never remove a previous version, even if the filesystem refused rollback.
    if (!existsSync(previous)) rmSync(stage, { recursive: true, force: true });
  }
}
if (import.meta.main) main();
