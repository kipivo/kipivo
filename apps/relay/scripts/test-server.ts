import { createRelayServer, type RelayServerOptions } from "../src/server.js";

// Exercise Bun's HTTP upgrade and WebSocket implementation with an independent client.
process.once("message", (options) => {
  const server = createRelayServer(options as RelayServerOptions);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!process.send || !address || typeof address === "string") {
      throw new Error("Expected a TCP listener and parent IPC channel");
    }
    process.send(address.port);
  });
});
process.on("disconnect", () => process.exit(0));
