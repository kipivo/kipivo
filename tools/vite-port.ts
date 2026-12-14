type Listener = { port?: number };

// Vite merges CLI options after reading the config file, before running plugin hooks.
export function fixedPort(port: number) {
  return {
    name: "kipivo:fixed-port",
    apply: "serve" as const,
    config({ server, preview }: { server?: Listener; preview?: Listener }) {
      for (const listener of [server, preview]) {
        if (listener?.port !== undefined && listener.port !== port) {
          throw new Error(`Port is fixed at ${port}. Remove --port ${listener.port}.`);
        }
      }
      const options = { port, strictPort: true };
      return { server: options, preview: options };
    },
  };
}
