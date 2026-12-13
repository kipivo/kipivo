import { createHash } from "node:crypto";
import { lstatSync, type BigIntStats } from "node:fs";
import type { Project } from "@kipivo/protocol/domain";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function folderIdentityFromStat(stat: BigIntStats) {
  if (!stat.isDirectory()) throw new Error("BOT_FOLDER_INVALID");
  return sha256([stat.dev, stat.ino, stat.birthtimeNs].join(":"));
}

export function folderIdentity(project: Project) {
  return folderIdentityFromStat(lstatSync(project.rootPath, { bigint: true }));
}
