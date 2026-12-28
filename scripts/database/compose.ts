import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { parseEnv } from "node:util";
import { serviceAddress } from "@kipivo/config/services";
import { checkDatabaseInvocation, checkDevelopmentDatabase, runMigrations } from "./migrate.js";

const root = resolve(import.meta.dirname, "../..");
const envFile = resolve(root, ".env");
const defaultPort = "55431";

function secret() {
  return randomBytes(32).toString("base64url");
}

function mismatchedDatabase() {
  return new Error(
    "Database settings do not match this local Compose instance. Check .env and DATABASE_URL.",
  );
}

function localConnection(url: string | undefined) {
  if (!url) throw mismatchedDatabase();
  const parsed = URL.parse(url);
  // Compare the original text too. Never accept host overrides, extra connection
  // parameters or characters that change meaning when saved in a dotenv file.
  if (
    !parsed ||
    !["postgresql:", "postgres:"].includes(parsed.protocol) ||
    !parsed.port ||
    parsed.port === "0" ||
    !/^[A-Za-z0-9._~%-]+$/.test(parsed.password) ||
    url !== `${parsed.protocol}//kipivo:${parsed.password}@127.0.0.1:${parsed.port}/kipivo`
  ) {
    throw mismatchedDatabase();
  }
  let password;
  try {
    password = decodeURIComponent(parsed.password);
  } catch {
    throw mismatchedDatabase();
  }
  if (/\p{Cc}/u.test(password)) throw mismatchedDatabase();
  return { url, password, dbPort: parsed.port };
}

function checkPort(dbPort: string) {
  return new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", () =>
      reject(
        new Error(`PostgreSQL port ${dbPort} is unavailable. Choose another port in DATABASE_URL.`),
      ),
    );
    server.listen(Number(dbPort), "127.0.0.1", () =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
}

export function projectName(directory: string) {
  return "kipivo-" + createHash("sha256").update(directory).digest("hex").slice(0, 12);
}

export function localDatabase(file: string, env: NodeJS.ProcessEnv) {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error("Expected a regular .env file in this checkout.");
  const saved = entry ? parseEnv(readFileSync(file, "utf8")) : null;
  if (saved && env.DATABASE_URL !== undefined && env.DATABASE_URL !== saved.DATABASE_URL) {
    throw mismatchedDatabase();
  }
  if (env.DATABASE_URL === undefined) checkDevelopmentDatabase(dirname(file), saved?.DATABASE_URL);

  const url = saved
    ? saved.DATABASE_URL
    : (env.DATABASE_URL ?? `postgresql://kipivo:${secret()}@127.0.0.1:${defaultPort}/kipivo`);
  const connection = localConnection(url);
  const settings = { ...saved, ...env };
  const web = serviceAddress("web", settings);
  const api = serviceAddress("api", settings);
  if (new Set([Number(connection.dbPort), web.port, api.port]).size !== 3) {
    throw new Error("The DATABASE_URL, APP_URL and API_URL ports must be different.");
  }
  if (saved) return connection;

  const contents = [
    "# Local Compose settings. Keep this file with the database volume.",
    `DATABASE_URL=${connection.url}`,
    `APP_URL=${web.origin}`,
    `API_URL=${api.origin}`,
    `BETTER_AUTH_SECRET=${secret()}`,
    `CREDENTIALS_KEY=${secret()}`,
    "",
  ];
  writeFileSync(file, contents.join("\n"), { flag: "wx", mode: 0o600 });
  return connection;
}

function run(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  capture = false,
) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}.`);
  return result.stdout?.trim() ?? "";
}

export async function runCompose(task: string | undefined) {
  if (!task || !["up", "setup", "down"].includes(task))
    throw new Error("Expected up, setup or down.");
  if (task !== "down") checkDatabaseInvocation();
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
    POSTGRES_PASSWORD: "unused",
    POSTGRES_HOST_PORT: defaultPort,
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
    const requested = process.env.DATABASE_URL;
    await checkPort(requested ? localConnection(requested).dbPort : defaultPort);
  }

  const { dbPort, password, url } = localDatabase(envFile, process.env);
  env.POSTGRES_PASSWORD = password;
  env.POSTGRES_HOST_PORT = dbPort;
  run("docker", [...compose, "up", "--wait", "--wait-timeout", "90", "postgres"], env);
  if (task === "setup") {
    const address = run("docker", [...compose, "port", "postgres", "5432"], env, true);
    if (address !== `127.0.0.1:${dbPort}`)
      throw new Error("Unexpected Compose endpoint. Migration stopped.");
    runMigrations(url);
  }
}

if (import.meta.main) {
  try {
    await runCompose(process.argv[2]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Compose failed");
    process.exitCode = 1;
  }
}
