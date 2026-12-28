import { createHash, randomUUID } from "node:crypto";

declare const __MYGO_BUILD_ID__: string;

// The same output directory can run on multiple replicas. Generate a fallback once per build.
export function versionDefines(build: boolean) {
  return { __MYGO_BUILD_ID__: JSON.stringify(build ? randomUUID() : "") };
}

export function deploymentVersion(env: NodeJS.ProcessEnv) {
  const id =
    env.RAILWAY_DEPLOYMENT_ID?.trim() ||
    env.RAILWAY_GIT_COMMIT_SHA?.trim() ||
    (typeof __MYGO_BUILD_ID__ === "string" ? __MYGO_BUILD_ID__ : "");
  return id ? createHash("sha256").update(id).digest("hex").slice(0, 20) : null;
}

export function versionResponse(env: NodeJS.ProcessEnv) {
  return Response.json(
    { version: deploymentVersion(env) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
