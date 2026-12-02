import { expect, test } from "bun:test";
import {
  createRunActivity,
  type ActivityContent,
  type ActivityRun,
  type Binding,
} from "../src/run-activity/controller";

function fixture() {
  const active = new Map<string, ReturnType<typeof instance>>();
  const updates: string[] = [];
  let number = 0;
  let saved: Binding | null = null;
  function instance(id: string) {
    return {
      getId: () => id,
      update: async (value: ActivityContent) => {
        updates.push(value.status);
      },
      end: async () => {
        active.delete(id);
      },
    };
  }
  const native = {
    getInstances: () => [...active.values()],
    start(_: ActivityContent, url: string) {
      expect(url).toContain("kipivo-mobile:///runs/");
      const id = String(++number);
      const activity = instance(id);
      active.set(id, activity);
      return activity;
    },
  };
  const make = () =>
    createRunActivity(
      async () => native,
      (binding) => {
        saved = binding;
      },
    );
  return { make, active, updates, read: () => saved };
}
const run = { id: "a", taskId: "t", status: "running" } as ActivityRun;
const content = { status: "Running", started: 1000, synced: "12:00" };

test("duplicate starts, switching runs and late updates keep a single activity", async () => {
  const device = fixture();
  const controller = device.make();
  await Promise.all([
    controller.start("u", "w", run, content),
    controller.start("u", "w", run, content),
  ]);
  expect([...device.active.keys()]).toEqual(["1"]);
  const first = controller.snapshot()!;
  await controller.start("u", "w", { ...run, id: "b" }, content);
  await controller.sync(first, null);
  expect([...device.active.keys()]).toEqual(["2"]);
  const resumed = device.make();
  await resumed.restore(device.read);
  await resumed.sync(resumed.snapshot()!, { ...content, status: "Review" });
  expect(device.updates).toEqual(["Review"]);
  await resumed.sync(resumed.snapshot()!, null);
  expect(device.active.size).toBe(0);
  expect(device.read()).toBeNull();
});

test("sign-out wins over pending starts and a dismissed activity is forgotten on restore", async () => {
  const device = fixture();
  const controller = device.make();
  await Promise.all([controller.start("u", "w", run, content), controller.end()]);
  expect(device.active.size).toBe(0);
  await controller.start("u", "w", run, content);
  device.active.clear();
  await device.make().restore(device.read);
  expect(device.read()).toBeNull();
});
