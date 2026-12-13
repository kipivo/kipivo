import assert from "node:assert/strict";
import test from "node:test";
import { evaluateNotificationGate, isWithinQuietWindow } from "./policy.js";

test("isWithinQuietWindow handles daytime, overnight wrap-around, and disabled windows", () => {
  assert.equal(isWithinQuietWindow(12, 12, 12), false);
  assert.equal(isWithinQuietWindow(10, 9, 17), true);
  assert.equal(isWithinQuietWindow(17, 9, 17), false);
  assert.equal(isWithinQuietWindow(23, 22, 7), true);
  assert.equal(isWithinQuietWindow(6, 22, 7), true);
  assert.equal(isWithinQuietWindow(7, 22, 7), false);
  assert.equal(isWithinQuietWindow(12, 22, 7), false);
});

test("evaluateNotificationGate enforces urgency override, active desktop, quiet hours, and rate budget", () => {
  assert.equal(
    evaluateNotificationGate({
      urgency: "normal",
      desktopActive: true,
      currentHour: 12,
      quietStartHour: 22,
      quietEndHour: 7,
      recentCount: 0,
      maxPerHour: 4,
    }).decision,
    "in_app_only",
  );
  assert.equal(
    evaluateNotificationGate({
      urgency: "normal",
      desktopActive: false,
      currentHour: 23,
      quietStartHour: 22,
      quietEndHour: 7,
      recentCount: 0,
      maxPerHour: 4,
    }).decision,
    "defer",
  );
  assert.equal(
    evaluateNotificationGate({
      urgency: "high",
      desktopActive: true,
      currentHour: 23,
      quietStartHour: 22,
      quietEndHour: 7,
      recentCount: 99,
      maxPerHour: 4,
    }).decision,
    "notify_now",
  );
  assert.equal(
    evaluateNotificationGate({
      urgency: "normal",
      desktopActive: false,
      currentHour: 14,
      quietStartHour: 22,
      quietEndHour: 7,
      recentCount: 4,
      maxPerHour: 4,
    }).decision,
    "suppress",
  );
});
