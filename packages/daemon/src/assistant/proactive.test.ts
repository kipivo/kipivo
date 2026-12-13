import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startDaemon } from "../runtime/server.js";

test("Phase 6: Goals, Routines, and 3-layer [CONFLICT] memory survive daemon restart and drive @kipivo/context deltas & decision/notification gates", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-phase6-"));

  try {
    // --- Boot Daemon #1 ---
    const daemon1 = await startDaemon({
      stateDir,
      hostId: "host_proactive_01",
      notificationPolicy: {
        quietHoursStartUtc: 22,
        quietHoursEndUtc: 7,
        maxNotificationsPerHour: 2,
      },
    });

    const ws = daemon1.engine.createWorkspace("Proactive Workspace");
    const goal = daemon1.proactive.createGoal({
      workspaceId: ws.id,
      title: "Maintain Green CI on canary",
      kind: "ongoing",
      domain: "engineering",
      description: "Detect and fix canary CI regressions quickly",
      rules: ["Never bypass PolicyEngine", "Require approval before pushing"],
      doneWhen: ["pnpm check green"],
    });
    const task = daemon1.proactive.addGoalTask({
      workspaceId: ws.id,
      goalId: goal.goalId,
      worker: "agent",
      state: "in_progress",
      title: "Monitor nightly build",
      doneWhen: ["Zero lint or test failures"],
    });
    daemon1.proactive.recordGoalProgress({
      workspaceId: ws.id,
      goalId: goal.goalId,
      summary: "Baseline build green",
    });

    // 3-layer conflict-aware memory
    daemon1.proactive.recordMemory({
      workspaceId: ws.id,
      key: "sqlite_driver",
      value: "Node 24 built-in node:sqlite",
      sourceRef: "adr-002",
    });
    const conflicted = daemon1.proactive.recordMemory({
      workspaceId: ws.id,
      key: "sqlite_driver",
      value: "better-sqlite3",
      sourceRef: "run_conflicting_99",
    });
    assert.equal(conflicted.conflict, true);
    assert.equal(conflicted.value, "Node 24 built-in node:sqlite");

    const memoryMdPath = path.join(daemon1.proactive.workspaceMemoryDir(ws.id), "MEMORY.md");
    const memoryMdText = fs.readFileSync(memoryMdPath, "utf8");
    assert.equal(memoryMdText.includes("[CONFLICT] sqlite_driver"), true);
    assert.equal(memoryMdText.includes("better-sqlite3"), true);

    // Routine scheduled 60s from now
    const routine = daemon1.proactive.createRoutine({
      workspaceId: ws.id,
      goalId: goal.goalId,
      name: "Nightly CI health check",
      intervalSeconds: 60,
      prompt: "Run routine canary check",
    });

    // Stop Daemon #1 completely
    await daemon1.stop("simulate restart");

    // --- Boot Daemon #2 on the exact same stateDir ---
    const daemon2 = await startDaemon({
      stateDir,
      hostId: "host_proactive_01",
      notificationPolicy: {
        quietHoursStartUtc: 22,
        quietHoursEndUtc: 7,
        maxNotificationsPerHour: 2,
      },
    });

    try {
      // 1. Verify Goal, Task, Progress, Memory, and Routine survived restart
      const recoveredGoal = daemon2.proactive.getGoalContext(goal.goalId);
      assert.ok(recoveredGoal);
      assert.equal(recoveredGoal.goal.title, "Maintain Green CI on canary");
      assert.equal(recoveredGoal.tasks.length, 1);
      assert.equal(recoveredGoal.tasks[0]?.taskId, task.taskId);
      assert.equal(recoveredGoal.progress.length, 1);

      const recoveredMemory = daemon2.proactive.listMemory(ws.id);
      assert.equal(recoveredMemory.length, 1);
      assert.equal(recoveredMemory[0]?.conflict, true);

      const recoveredRoutines = daemon2.proactive.listRoutines(ws.id);
      assert.equal(recoveredRoutines.length, 1);
      assert.equal(recoveredRoutines[0]?.routineId, routine.routineId);

      // 2. Multi-turn @kipivo/context compilation + baseline acknowledgement + delta + compaction reset
      const convId = `goal:${goal.goalId}`;
      const turn1 = daemon2.proactive.compileTurn({
        workspaceId: ws.id,
        conversationId: convId,
        purpose: "goal",
        goalId: goal.goalId,
        userMessage: "Check status after restart.",
      });
      assert.equal(
        turn1.instruction.includes("[Host Goal State: Maintain Green CI on canary"),
        true,
      );
      assert.equal(turn1.instruction.includes("[CONFLICT] sqlite_driver"), true);
      daemon2.proactive.acknowledgeTurnBaseline(convId, turn1.nextBaseline);

      // Unchanged turn 2 -> zero-delta continuation
      const turn2 = daemon2.proactive.compileTurn({
        workspaceId: ws.id,
        conversationId: convId,
        purpose: "goal",
        goalId: goal.goalId,
        userMessage: "Any new errors?",
      });
      assert.equal(turn2.hasHostDelta, false);
      assert.equal(turn2.continuation, "Any new errors?");

      // Resolve memory conflict + update goal rule -> turn 3 emits minimal delta
      daemon2.proactive.resolveMemoryConflict({
        workspaceId: ws.id,
        key: "sqlite_driver",
        chosenValue: "Node 24 built-in node:sqlite (confirmed)",
        sourceRef: "human_review",
      });
      daemon2.proactive.updateGoal(goal.goalId, {
        rules: ["Never bypass PolicyEngine", "Require approval before pushing or tagging"],
      });

      const turn3 = daemon2.proactive.compileTurn({
        workspaceId: ws.id,
        conversationId: convId,
        purpose: "goal",
        goalId: goal.goalId,
        userMessage: "Proceed.",
      });
      assert.equal(turn3.hasHostDelta, true);
      assert.equal(
        turn3.continuation.includes("Rule #2 replaced: Require approval before pushing or tagging"),
        true,
      );
      assert.equal(turn3.continuation.includes("MEMORY.md changed on disk"), true);
      assert.equal(turn3.continuationKey, turn1.continuationKey);

      // Compaction invalidates baseline -> next turn re-emits full Goal snapshot
      daemon2.proactive.invalidateBaseline(convId);
      const turn4 = daemon2.proactive.compileTurn({
        workspaceId: ws.id,
        conversationId: convId,
        purpose: "goal",
        goalId: goal.goalId,
        userMessage: "Continue after compaction.",
      });
      assert.equal(
        turn4.continuation.includes("[Host Goal State: Maintain Green CI on canary"),
        true,
      );

      // 3. Lightweight Event Decision Gate: noisy event skips Coding Agent; CI failure wakes it
      const noisyEval = await daemon2.proactive.evaluateIncomingEvent({
        workspaceId: ws.id,
        event: {
          eventId: "evt_noise_1",
          source: "github",
          occurredAt: new Date().toISOString(),
          body: "Someone starred the repository",
        },
      });
      assert.equal(noisyEval.shouldWakeCodingAgent, false);
      assert.equal(noisyEval.decisions[0]?.action, "record");

      const failureEval = await daemon2.proactive.evaluateIncomingEvent({
        workspaceId: ws.id,
        event: {
          eventId: "evt_fail_1",
          source: "github",
          occurredAt: new Date().toISOString(),
          body: "CI workflow failed with test error on canary",
        },
      });
      assert.equal(failureEval.shouldWakeCodingAgent, true);
      assert.equal(failureEval.decisions[0]?.action, "do");

      // 4. Evaluate due routine after advancing clock past intervalSeconds
      const dueResults = await daemon2.proactive.evaluateDueRoutines(Date.now() + 120_000);
      assert.equal(dueResults.length, 1);
      assert.equal(dueResults[0]?.routineId, routine.routineId);
      assert.equal(dueResults[0]?.shouldWakeCodingAgent, true);

      // 5. Noise-Gated Notification Policy (active desktop, quiet hours, rate budget, high-urgency override)
      const daytimeMs = Date.parse("2026-12-11T14:00:00.000Z");
      const quietMs = Date.parse("2026-12-11T23:30:00.000Z");

      const activeDesktop = daemon2.proactive.evaluateNotificationPolicy(
        {
          workspaceId: ws.id,
          category: "goal_progress",
          urgency: "normal",
          desktopActive: true,
          deepLinkPath: `/workspaces/${ws.id}`,
          shortTitle: "Goal progress updated",
        },
        daytimeMs,
      );
      assert.equal(activeDesktop.decision, "in_app_only");

      const quietNormal = daemon2.proactive.evaluateNotificationPolicy(
        {
          workspaceId: ws.id,
          category: "routine_digest",
          urgency: "normal",
          desktopActive: false,
          deepLinkPath: `/workspaces/${ws.id}`,
          shortTitle: "Nightly summary ready",
        },
        quietMs,
      );
      assert.equal(quietNormal.decision, "defer");

      // High-urgency approval passes even during quiet hours (content-free payload)
      const quietUrgent = daemon2.proactive.evaluateNotificationPolicy(
        {
          workspaceId: ws.id,
          category: "approval_required",
          urgency: "high",
          desktopActive: false,
          deepLinkPath: `/approvals/apr_1`,
          shortTitle: "Approval required on MacBook Pro",
        },
        quietMs,
      );
      assert.equal(quietUrgent.decision, "notify_now");
      assert.equal(quietUrgent.contentFreePayload?.deepLinkPath, "/approvals/apr_1");

      // Exhaust hourly budget (max=2 -> 1st ok, 2nd ok, 3rd normal suppressed)
      const n1 = daemon2.proactive.evaluateNotificationPolicy(
        {
          workspaceId: ws.id,
          category: "run_failed",
          urgency: "normal",
          desktopActive: false,
          deepLinkPath: "/runs/1",
          shortTitle: "Run failed",
        },
        daytimeMs,
      );
      const n2 = daemon2.proactive.evaluateNotificationPolicy(
        {
          workspaceId: ws.id,
          category: "run_failed",
          urgency: "normal",
          desktopActive: false,
          deepLinkPath: "/runs/2",
          shortTitle: "Run failed",
        },
        daytimeMs + 1000,
      );
      const n3 = daemon2.proactive.evaluateNotificationPolicy(
        {
          workspaceId: ws.id,
          category: "run_failed",
          urgency: "normal",
          desktopActive: false,
          deepLinkPath: "/runs/3",
          shortTitle: "Run failed",
        },
        daytimeMs + 2000,
      );
      assert.equal(n1.decision, "notify_now");
      assert.equal(n2.decision, "notify_now");
      assert.equal(n3.decision, "suppress");
    } finally {
      await daemon2.stop("phase 6 test complete");
    }
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
