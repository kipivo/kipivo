import { Hono } from "hono";

export function createHealthRoutes(options: { apiVersion: string }): Hono {
  const routes = new Hono();

  routes.get("/", (c) =>
    c.json({
      status: "ok",
      service: "kipivo-cloud-api",
      version: options.apiVersion,
    }),
  );

  return routes;
}
