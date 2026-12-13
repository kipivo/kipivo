import type { DaemonServices } from "./daemon-services.js";
import type { RpcContract, CheckPath, RpcRuntime } from "./rpc-contract.js";
import path from "node:path";
import {
  createDiagnosticBundle,
  createOnlineBackup,
  exportWorkspaceBundle,
  importWorkspaceBundle,
  readWorkspaceExportFile,
  verifyBackupSnapshot,
  writeDiagnosticBundleFile,
  writeWorkspaceExportFile,
} from "@kipivo/storage";
export function backupRoutes(
  api: RpcContract,
  { storage, fsStorage, clock }: Pick<DaemonServices, "storage" | "fsStorage" | "clock">,
  {
    stateDir,
    hostId,
    checkPath,
  }: Pick<RpcRuntime, "stateDir" | "hostId"> & { checkPath: CheckPath },
) {
  const timestamp = () => clock.nowIso().replaceAll(":", "-").replaceAll(".", "-");
  return {
    backup: {
      create: api.backup.create.handler(async ({ input }) => {
        const outputDir = input?.outputDir ?? path.join(stateDir, "backups");
        checkPath(outputDir);
        const result = await createOnlineBackup(storage, {
          outputDir,
          hostId,
          nowIso: clock.nowIso,
        });
        return {
          backupPath: result.backupPath,
          manifestPath: result.manifestPath,
          createdAt: result.manifest.createdAt,
          hostId: result.manifest.hostId,
          schemaEpoch: result.manifest.schemaEpoch,
          schemaHash: result.manifest.schemaHash,
          pagesCopied: result.manifest.pagesCopied,
          dbByteSize: result.manifest.dbByteSize,
          dbSha256: result.manifest.dbSha256,
        };
      }),
      verify: api.backup.verify.handler(({ input }) => {
        checkPath(input.backupDbPath);
        return verifyBackupSnapshot(input.backupDbPath);
      }),
      exportWorkspace: api.backup.exportWorkspace.handler(({ input }) => {
        const bundle = exportWorkspaceBundle(storage, fsStorage, {
          workspaceId: input.workspaceId,
          sourceHostId: hostId,
          ...(input.includeArtifactBlobs !== undefined
            ? { includeArtifactBlobs: input.includeArtifactBlobs }
            : {}),
          nowIso: clock.nowIso,
        });
        const stamp = timestamp();
        const outputPath =
          input.outputPath ??
          path.join(stateDir, "exports", `${input.workspaceId}-${stamp}.kipivo-export.json`);
        checkPath(outputPath);
        const written = writeWorkspaceExportFile(bundle, outputPath);
        return {
          exportPath: written.exportPath,
          workspaceId: input.workspaceId,
          sha256: written.sha256,
          byteSize: written.byteSize,
          counts: written.counts,
        };
      }),
      importWorkspace: api.backup.importWorkspace.handler(({ input }) => {
        checkPath(input.inputPath);
        const bundle = readWorkspaceExportFile(input.inputPath);
        for (const p of bundle.projects)
          checkPath(
            input.projectPathMap?.[p.id] ?? input.projectPathMap?.[p.rootPath] ?? p.rootPath,
            false,
          );
        return importWorkspaceBundle({ storage, fsStorage }, bundle, {
          targetHostId: hostId,
          ...(input.projectPathMap ? { projectPathMap: input.projectPathMap } : {}),
          ...(input.targetWorkspaceId ? { targetWorkspaceId: input.targetWorkspaceId } : {}),
          nowIso: clock.nowIso,
        });
      }),
    },
    diagnostics: {
      export: api.diagnostics.export.handler(({ input }) => {
        const bundle = createDiagnosticBundle(storage, {
          hostId,
          ...(input?.maxEventsPerWorkspace !== undefined
            ? { maxEventsPerWorkspace: input.maxEventsPerWorkspace }
            : {}),
          nowIso: clock.nowIso,
        });
        const stamp = timestamp();
        const outputPath =
          input?.outputPath ?? path.join(stateDir, "diagnostics", `diagnostics-${stamp}.json`);
        checkPath(outputPath);
        const written = writeDiagnosticBundleFile(bundle, outputPath);
        return {
          bundlePath: written.bundlePath,
          sha256: written.sha256,
          byteSize: written.byteSize,
          redactionCount: written.redactionCount,
          workspaceCount: bundle.workspaces.length,
        };
      }),
    },
  };
}
