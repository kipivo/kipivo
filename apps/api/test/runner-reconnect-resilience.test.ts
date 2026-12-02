import { afterAll, beforeAll, expect, test } from "bun:test";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { FixtureRunner, harness, scenario } from "./harness";

let app: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  app = await harness({ lostGraceMs: 30_000 });
}, 15_000);
afterAll(() => app?.close());

const journal = Array.from({ length: 80 }, (_, index) => ({
  seq: index + 1,
  kind: "fixture.output",
  payload: { text: `Recorded event ${index + 1}` },
}));

test.each(["merge", "cancel"] as const)(
  "a running Runner resumes its event stream and replays a pending %s after another disconnect",
  async (intent) => {
    const s = await scenario(app.url);
    const { id: runId } = await s.create();
    let runner = new FixtureRunner(app.url, s.headers);
    const batch = async (events: typeof journal, ack: number) => {
      runner.send("events", { run_id: runId, events });
      expect((await runner.take("ack", runId)).seq).toBe(ack);
    };
    const reconnect = async (localCursor: number, committedCursor: number) => {
      runner.close();
      await s.online(false);
      runner = new FixtureRunner(app.url, s.headers);
      const welcome = await runner.hello([{ run_id: runId, last_acked_seq: localCursor }]);
      expect(welcome.resume).toEqual([{ run_id: runId, last_acked_seq: committedCursor }]);
    };
    const readEvents = () => s.client.listEvents({ runId, afterSeq: 0 });
    try {
      await runner.hello();
      await runner.take("run.start", runId);
      runner.send("accepted", { run_id: runId });
      await batch(journal.slice(0, 20), 20);
      await batch(journal.slice(21, 40), 20);
      expect(await readEvents()).toEqual(journal.slice(0, 20));
      await reconnect(0, 20);
      expect(await s.read(runId)).toMatchObject({ status: "running" });
      await batch(journal.slice(20, 40), 40);
      await batch(journal.slice(40, 60), 60);

      if (intent === "merge") {
        runner.send("diff", { run_id: runId });
        runner.send("checks", { run_id: runId });
        runner.send("finished", { run_id: runId });
        await s.waitStatus(runId, "awaiting_review");
        await s.client.runs.approve({ runId, headSha: fixtures.finished.message.head_sha });
      } else {
        await s.client.runs.cancel({ runId });
      }
      const command = await runner.take(`run.${intent}`, runId);
      await batch(journal.slice(60), 80);

      // The Runner saw the command but lost the last ACK and disconnected before reporting its outcome.
      await reconnect(60, 80);
      expect(await s.read(runId)).toMatchObject({
        status: intent === "merge" ? "merging" : "cancelling",
      });
      expect(await runner.take(`run.${intent}`, runId)).toEqual(command);
      await batch(
        journal.slice(60).map((event) => ({ ...event, payload: { text: "duplicate" } })),
        80,
      );
      runner.send(intent === "merge" ? "merged" : "cancelled", { run_id: runId });
      await s.waitStatus(runId, intent === "merge" ? "merged" : "cancelled");
      expect(await readEvents()).toEqual(journal);
    } finally {
      runner.close();
    }
  },
  15_000,
);
