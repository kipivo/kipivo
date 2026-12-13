import type { DaemonServices } from "./daemon-services.js";
import type { createRpcHandler } from "./daemon-rpc.js";
import http from "node:http";
import path from "node:path";
import { PolicyEngine } from "@kipivo/core";

export function createDaemonHttpServer(
  {
    storage,
    hash,
    engine,
    botPlans,
  }: Pick<DaemonServices, "storage" | "hash" | "engine" | "botPlans">,
  {
    rpcHandler,
    stateDir,
    token,
  }: { rpcHandler: ReturnType<typeof createRpcHandler>; stateDir: string; token: string },
) {
  return http.createServer(async (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const reqUrl = new URL(req.url ?? "/", "http://kipivo.local");
    if (req.method === "POST" && reqUrl.pathname === "/v1/bot-browser/authorize") {
      let ok = false;
      try {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2048) throw new Error("Invalid request");
        }
        const { userId, botId, action } = JSON.parse(body);
        const bot = storage.bots.list().find((b) => b.id === botId);
        ok =
          botPlans.desktopActive() &&
          typeof userId === "string" &&
          !!userId.trim() &&
          path.basename(path.dirname(stateDir)) === "users" &&
          path.basename(stateDir) === hash.sha256Hex(userId) &&
          !!bot &&
          !bot.disabled &&
          [
            "open",
            "read",
            "screenshot",
            "click",
            "fill",
            "pause",
            "takeover",
            "resume",
            "close",
            "clear",
          ].includes(action) &&
          new PolicyEngine().evaluate({
            bot: true,
            runId: botId,
            actionKind: "browser." + action,
            arguments: {},
          }).effect === "require_approval";
      } catch {
        /* Invalid or incomplete requests are denied. */
      }
      res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok }));
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/events/stream") {
      const workspaceId = reqUrl.searchParams.get("workspaceId");
      if (!workspaceId) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Missing workspaceId query parameter" }));
        return;
      }
      const afterSeqRaw = Number.parseInt(reqUrl.searchParams.get("afterSeq") ?? "0", 10);
      const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? afterSeqRaw : 0;
      const runIdFilter = reqUrl.searchParams.get("runId")?.trim() || null;

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(`: connected workspace=${workspaceId}\n\n`);

      // Paginated backlog catch-up so clients resuming after >200 events never drop history
      let cursor = afterSeq;
      let replayed = 0;

      while (!res.writableEnded) {
        const pageSize = 200;
        const batch = storage.events.listAfter({ workspaceId, afterSeq: cursor, limit: pageSize });
        if (batch.length === 0) break;
        for (const ev of batch) {
          res.write(
            `id: ${ev.workspaceSeq}\nevent: workspace_event\ndata: ${JSON.stringify(ev)}\n\n`,
          );
          cursor = ev.workspaceSeq;
          replayed += 1;
        }
        if (batch.length < pageSize) break;
      }
      if (!res.writableEnded) {
        res.write(
          `event: sync_ready\ndata: ${JSON.stringify({ workspaceId, lastSeq: cursor, replayed })}\n\n`,
        );
      }

      const offEvent = engine.onWorkspaceEvent((ev) => {
        if (ev.workspaceId !== workspaceId || ev.workspaceSeq <= cursor || res.writableEnded) {
          return;
        }
        cursor = ev.workspaceSeq;
        res.write(
          `id: ${ev.workspaceSeq}\nevent: workspace_event\ndata: ${JSON.stringify(ev)}\n\n`,
        );
      });
      const offChunk = engine.onStreamChunk((chunk) => {
        if (chunk.workspaceId !== workspaceId || res.writableEnded) return;
        if (runIdFilter && chunk.runId !== runIdFilter) return;
        res.write(`event: stream_chunk\ndata: ${JSON.stringify(chunk)}\n\n`);
      });

      const cleanup = () => {
        offEvent();
        offChunk();
      };
      req.once("close", cleanup);
      res.once("close", cleanup);
      return;
    }

    const handled = await rpcHandler.handle(req, res, { prefix: "/rpc" });
    if (!handled.matched) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
    }
  });
}
