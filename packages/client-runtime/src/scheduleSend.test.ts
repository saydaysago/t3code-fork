// oxlint-disable effecttsgo/global-date -- Tests build local calendar times.
import { expect, it } from "vite-plus/test";

import {
  buildScheduleSendInput,
  fromLocalDateTimeInputValue,
  isPendingScheduledSend,
  isScheduleSendTimeValid,
  rescheduleSendInput,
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

it("sends files along and leaves them out when there are none", () => {
  const thread = {
    environmentId: "env" as never,
    id: "thread-1" as never,
    projectId: "project-1" as never,
    modelSelection: { instanceId: "claude" as never, model: "opus" },
    runtimeMode: "full-access" as never,
    interactionMode: "default" as never,
  };
  const image = {
    type: "image",
    id: "pending-1",
    name: "a.png",
    mimeType: "image/png",
    sizeBytes: 3,
  } as const;
  const base = { thread, prompt: "look", at: local(9, 4), creationSource: "web" } as const;
  expect(buildScheduleSendInput({ ...base, attachments: [image as never] }).attachments).toEqual([
    image,
  ]);
  expect("attachments" in buildScheduleSendInput({ ...base, attachments: [] })).toBe(false);
});

it("lists only enabled one-time tasks that have yet to run", () => {
  const once = { type: "once", runAt: "2026-12-09T12:00:00.000Z" } as const;
  const pending = { enabled: true, schedule: once, nextRunAt: "2026-12-09T12:00:00.000Z" };
  expect(isPendingScheduledSend(pending)).toBe(true);
  expect(isPendingScheduledSend({ ...pending, enabled: false })).toBe(false);
  expect(isPendingScheduledSend({ ...pending, nextRunAt: null })).toBe(false);
  expect(
    isPendingScheduledSend({ ...pending, schedule: { type: "interval", everyMs: 60_000 } }),
  ).toBe(false);
});

it("reschedules a send in place and keeps its thread", () => {
  const task = {
    id: "task-1",
    title: "t",
    prompt: "p",
    enabled: true,
    schedule: { type: "once", runAt: "2026-12-09T12:00:00.000Z" },
    projectId: "project-1",
    threadId: "thread-1",
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "claude", model: "opus" },
    runtimeMode: "full-access",
    interactionMode: "default",
    attachments: [
      { type: "image", id: "scheduled-1", name: "a", mimeType: "image/png", sizeBytes: 1 },
    ],
  } as never;
  const at = local(10, 4);
  const input = rescheduleSendInput(task, at);
  expect(input).toMatchObject({
    id: "task-1",
    requireExisting: true,
    schedule: { type: "once", runAt: at.toISOString() },
    threadId: "thread-1",
    threadMode: "continue",
  });
  // Left out, so the server keeps the stored files.
  expect("attachments" in input).toBe(false);
});
