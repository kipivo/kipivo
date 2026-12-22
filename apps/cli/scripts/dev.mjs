import "../../../scripts/workspace/typescript.mjs";

// The detached service relaunches this entry with a fresh Node process.
await import("../src/index.js");
