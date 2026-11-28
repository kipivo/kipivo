import { expect, test } from "bun:test";
import fixtures from "../fixtures/ws-messages.json";
import { runnerMessage, runStart, serverMessage } from "./ws";

for (const [name, { direction, message }] of Object.entries(fixtures)) {
  test(`wire fixture ${name}`, () => {
    const schema = direction === "runner" ? runnerMessage : serverMessage;
    expect(schema.parse(message)).toEqual(message);
    if (message.type !== "ping" && message.type !== "pong") {
      const other = direction === "runner" ? serverMessage : runnerMessage;
      expect(other.safeParse(message).success).toBe(false);
    }
  });
}

test("run.start accepts only the declared fields", () => {
  for (const key of ["command", "env", "path", "local_path", "cwd", "commands"]) {
    expect(runStart.safeParse({ ...fixtures.start.message, [key]: "forbidden" }).success).toBe(
      false,
    );
  }
});
