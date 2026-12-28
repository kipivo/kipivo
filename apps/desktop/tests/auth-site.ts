import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { serve } from "bun";

type Api = (request: Request) => Response | Promise<Response>;
type TestDatabase = { db: unknown; close(): Promise<void> };
type CreateApi = (db: unknown, settings: { baseURL: string; secret: string }) => Api;

// An optional contract test can run the reference checkout directly. Imports
// use its pinned dependencies, and storage is always a disposable PGlite DB.
const root = process.argv[2];
if (!root) throw new Error("Expected a reference checkout");
const source = (relative: string) => import(pathToFileURL(join(root, relative)).href);
const { createTestDatabase }: { createTestDatabase(): Promise<TestDatabase> } = await source(
  "packages/db/src/testing.ts",
);
const { createApi }: { createApi: CreateApi } = await source("apps/api/src/app.ts");
const database = await createTestDatabase();
let handler: Api | undefined;
const server = serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    if (!handler || !new URL(request.url).pathname.startsWith("/api/auth/"))
      return new Response(null, { status: 404 });
    return handler(request);
  },
  error: () => Response.json({}, { status: 500 }),
});
const origin = server.url.origin;
try {
  const api = createApi(database.db, { baseURL: origin, secret: randomUUID() });
  handler = api;
  if (!(await api(new Request(origin + "/api/health"))).ok) throw new Error();
  let cookie = "";
  async function browser(path: string, body?: Record<string, string>) {
    const response = await api(
      new Request(origin + "/api/auth/" + path, {
        method: body ? "POST" : "GET",
        headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    if (!response.ok) throw new Error("test browser request failed");
    return response;
  }
  const created = await browser("sign-up/email", {
    name: "Local user",
    email: "local@example.test",
    password: randomUUID(),
  });
  const session = created.headers
    .getSetCookie()
    .find((c) => c.startsWith("kipivo.session_token="))
    ?.split(";")[0];
  if (!session) throw new Error("Missing test session");
  cookie = session;
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  process.stdout.write(origin + "\n");
  for await (const line of lines) {
    if (line === "exit") break;
    if (!/^[A-HJ-NP-Z2-9]{8}$/.test(line)) throw new Error();
    const review = await browser("device?user_code=" + line);
    const client: unknown = await review.json();
    if (
      !client ||
      typeof client !== "object" ||
      !("client_id" in client) ||
      client.client_id !== "kipivo-desktop"
    )
      throw new Error("Unexpected device client");
    await browser("device/approve", { userCode: line });
    process.stdout.write("approved\n");
  }
  lines.close();
  process.stdin.unref();
} finally {
  await server.stop(true);
  await database.close();
}
