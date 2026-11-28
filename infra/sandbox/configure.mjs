#!/usr/local/bin/node
import { stdin } from "node:process";
import { readJson, requestLimit } from "./browser-wire.mjs";
import {
  credentialsFile,
  privateDirectory,
  privateWrite,
  readCredentials,
  registration,
  requireRoot,
  runnerHome,
} from "./layout.mjs";

try {
  requireRoot();
  const credentials = registration(await readJson(stdin, requestLimit));
  await privateDirectory(runnerHome);
  const previous = await readCredentials();
  if (previous && previous.runner_id !== credentials.runner_id) {
    throw new Error("Sandbox runner identity mismatch");
  }
  if (JSON.stringify(previous) !== JSON.stringify(credentials)) {
    await privateWrite(credentialsFile, JSON.stringify(credentials));
  }
} catch {
  console.error("Could not enroll the sandbox runner");
  process.exitCode = 1;
}
