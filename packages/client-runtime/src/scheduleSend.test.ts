// @effect-diagnostics globalDate:off -- Tests build local calendar times.
import { expect, it } from "vite-plus/test";

import {
  buildScheduleSendInput,
  fromLocalDateTimeInputValue,
  isScheduleSendTimeValid,
  scheduleSendQuickPicks,
  scheduleSendTitle,
  toLocalDateTimeInputValue,
} from "./scheduleSend.ts";

const local = (day: number, hours: number, minutes = 0) =>
  new Date(2026, 11, day, hours, minutes, 0, 0);

it("offers quick picks in time order and drops ones that already passed", () => {
  const evening = scheduleSendQuickPicks(local(8, 20, 30));
  expect(evening.map((pick) => pick.id)).toEqual([
    "in_1h",
    "tonight_11pm",
    "in_3h",
    "next_4am",
    "tomorrow_9am",
  ]);
  expect(evening.find((pick) => pick.id === "next_4am")?.at).toEqual(local(9, 4));

  const lateNight = scheduleSendQuickPicks(local(8, 23, 30));
  expect(lateNight.map((pick) => pick.id)).not.toContain("tonight_11pm");

  const earlyMorning = scheduleSendQuickPicks(local(9, 1, 0));
  expect(earlyMorning.find((pick) => pick.id === "next_4am")?.at).toEqual(local(9, 4));
});

it("needs a time at least a minute ahead", () => {
  const now = local(8, 12);
  expect(isScheduleSendTimeValid(local(8, 12, 0), now)).toBe(false);
  expect(isScheduleSendTimeValid(local(8, 12, 2), now)).toBe(true);
  expect(isScheduleSendTimeValid(new Date(Number.NaN), now)).toBe(false);
});

it("round-trips datetime-local values in local time", () => {
  const at = local(9, 4, 5);
  expect(toLocalDateTimeInputValue(at)).toBe("2026-12-09T04:05");
  expect(fromLocalDateTimeInputValue("2026-12-09T04:05")).toEqual(at);
  expect(fromLocalDateTimeInputValue("2026-02-30T04:05")).toBeNull();
  expect(fromLocalDateTimeInputValue("")).toBeNull();
});

it("titles the task from the first non-empty line", () => {
  expect(scheduleSendTitle("\n  fix the build  \nmore")).toBe("fix the build");
  expect(scheduleSendTitle("x".repeat(80))).toBe(`${"x".repeat(59)}…`);
});

it("binds the task to the thread and continues its conversation", () => {
  const at = local(9, 4);
  const input = buildScheduleSendInput({
    thread: {
      environmentId: "env" as never,
      id: "thread-1" as never,
      projectId: "project-1" as never,
      modelSelection: { instanceId: "claude" as never, model: "opus" },
      runtimeMode: "full-access" as never,
      interactionMode: "default" as never,
    },
    prompt: "  run the tests  ",
    at,
    creationSource: "web",
  });
  expect(input).toMatchObject({
    prompt: "run the tests",
    enabled: true,
    schedule: { type: "once", runAt: at.toISOString() },
    threadId: "thread-1",
    threadMode: "continue",
    projectId: "project-1",
    creationSource: "web",
  });
});

it("schedules a new thread from a draft using its workspace strategy", () => {
  const at = local(9, 4);
  const input = buildScheduleSendInput({
    thread: {
      environmentId: "env" as never,
      id: null,
      projectId: "project-1" as never,
      modelSelection: { instanceId: "claude" as never, model: "opus" },
      runtimeMode: "full-access" as never,
      interactionMode: "default" as never,
      workspaceStrategy: { type: "worktree", baseRef: "main" as never, startFromOrigin: true },
    },
    prompt: "  start overnight refactor  ",
    at,
    creationSource: "web",
  });
  expect(input).toMatchObject({
    prompt: "start overnight refactor",
    enabled: true,
    schedule: { type: "once", runAt: at.toISOString() },
    threadId: null,
    threadMode: "new_thread",
    workspaceStrategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
    projectId: "project-1",
    creationSource: "web",
  });
});
