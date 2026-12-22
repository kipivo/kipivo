import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

const root = resolve(import.meta.dirname, "../..");
const envFile = resolve(root, ".env");
const defaultPort = "55431";

function port(value) {
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) {
    throw new Error("Use a port between 1 and 65535.");
  }
  return value;
}

function secret() {
  return randomBytes(32).toString("base64url");
}

function checkPort(dbPort) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", () =>
      reject(
        new Error(`PostgreSQL port ${dbPort} is unavailable. Set KIPIVO_DB_PORT before setup.`),
      ),
    );
    server.listen(Number(dbPort), "127.0.0.1", () => server.close(resolve));
  });
}

export function projectName(directory) {
  return "kipivo-" + createHash("sha256").update(directory).digest("hex").slice(0, 12);
}

export function localDatabase(file, env) {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error("Expected a regular .env file in this checkout.");
  const saved = entry ? parseEnv(readFileSync(file, "utf8")) : null;
  const dbPort = port(env.KIPIVO_DB_PORT ?? saved?.KIPIVO_DB_PORT ?? defaultPort);
  const password = saved ? URL.parse(saved.DATABASE_URL ?? "")?.password : secret();
  const url = `postgresql://kipivo:${password}@127.0.0.1:${dbPort}/kipivo`;
  if (
    !password ||
    !/^[A-Za-z0-9_-]+$/.test(password) ||
    (saved && (saved.KIPIVO_DB_PORT !== dbPort || saved.DATABASE_URL !== url)) ||
    (env.DATABASE_URL && env.DATABASE_URL !== url)
  ) {
    throw new Error(
      "Existing database settings do not match this local Compose instance. Check .env and DATABASE_URL.",
    );
  }

  if (!saved) {
    const webPort = port(env.WEB_PORT ?? "3100");
    const apiPort = port(env.API_PORT ?? "3101");
    if (new Set([dbPort, webPort, apiPort]).size !== 3) {
      throw new Error("KIPIVO_DB_PORT, WEB_PORT and API_PORT must be different.");
    }
    const contents = [
      "# Local Compose settings. Keep this file with the database volume.",
      `KIPIVO_DB_PORT=${dbPort}`,
      `DATABASE_URL=${url}`,
      `BETTER_AUTH_URL=http://127.0.0.1:${webPort}`,
      `BETTER_AUTH_SECRET=${secret()}`,
      `WEB_PORT=${webPort}`,
      `API_PORT=${apiPort}`,
      `API_UPSTREAM_URL=http://127.0.0.1:${apiPort}`,
      "",
    ];
    writeFileSync(file, contents.join("\n"), { flag: "wx", mode: 0o600 });
  }
  return { dbPort, password, url };
}

function run(command, args, env = process.env, capture = false) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}.`);
  return result.stdout?.trim();
}

async function main(task) {
  if (!["up", "setup", "down"].includes(task)) throw new Error("Expected up, setup or down.");
  const endpoint = run(
    "docker",
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    process.env,
    true,
  );
  if (
    ![endpoint, process.env.DOCKER_HOST ?? endpoint].every((host) =>
      /^(unix|npipe):\/\//.test(host),
    )
  ) {
    throw new Error("Select a local Docker context for the development database.");
  }

  const project = projectName(root);
  const compose = ["compose", "--project-name", project, "--file", "compose.yaml"];
  const env = {
    ...process.env,
    COMPOSE_DISABLE_ENV_FILE: "1",
    KIPIVO_DB_PASSWORD: "unused",
    KIPIVO_DB_PORT: defaultPort,
  };
  if (task === "down") return run("docker", [...compose, "down"], env);

  if (!existsSync(envFile)) {
    const volumes = run(
      "docker",
      ["volume", "ls", "--quiet", "--filter", `label=com.docker.compose.project=${project}`],
      env,
      true,
    );
    if (volumes)
      throw new Error("This checkout already has a Compose volume. Restore its .env first.");
    await checkPort(port(process.env.KIPIVO_DB_PORT ?? defaultPort));
  }

  const { dbPort, password, url } = localDatabase(envFile, process.env);
  env.KIPIVO_DB_PASSWORD = password;
  env.KIPIVO_DB_PORT = dbPort;
  run("docker", [...compose, "up", "--wait", "--wait-timeout", "90", "postgres"], env);
  if (task === "setup") {
    const address = run("docker", [...compose, "port", "postgres", "5432"], env, true);
    if (address !== `127.0.0.1:${dbPort}`)
      throw new Error("Unexpected Compose endpoint. Migration stopped.");
    run(
      process.execPath,
      ["--import", "./scripts/workspace/typescript.mjs", "packages/db/src/migrate.ts"],
      {
        ...process.env,
        DATABASE_URL: url,
      },
    );
  }
}

if (import.meta.main) {
  try {
    await main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
