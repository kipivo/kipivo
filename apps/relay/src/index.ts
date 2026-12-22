import { createRelayServer, resolveRelayConfig } from "./server.js";

const { host, port, ticketSecret } = resolveRelayConfig();
const server = createRelayServer({ ticketSecret });

server.listen(port, host, () => {
  console.log(`Relay listening on http://${host === "::" ? "[::]" : host}:${port}`);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
