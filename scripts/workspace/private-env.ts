// Vite initializes its debug namespaces on import. Its env trace prints every
// resolved value, including server credentials. Keep other debug output enabled.
if (process.env.DEBUG || process.argv.some((arg) => arg === "--debug" || arg === "-d")) {
  process.env.DEBUG = [process.env.DEBUG, "-vite:env"].filter(Boolean).join(",");
}
