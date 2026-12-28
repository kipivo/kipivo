import { createRelayServer, resolveRelayConfig } from "./server.js";

const { host, port, ticketSecret } = resolveRelayConfig();
const server = createRelayServer({ ticketSecret });

server.listen(port, host, () => {
  const address = host.includes(":") ? `[${host}]` : host;
  console.log(`Relay listening on http://${address}:${port}`);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
