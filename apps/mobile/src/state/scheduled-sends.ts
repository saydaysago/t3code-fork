import { isPendingScheduledSend } from "@t3tools/client-runtime/schedule-send";
import type {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentServerConfigsAtom, serverEnvironment } from "./server";

/**
 * Fork: one-time tasks still waiting to send ("Send at…"), for the thread list. Threads with
 * one show its time; ones that will start a new thread list beside the unsent drafts.
 */
export interface ScheduledSend {
  readonly environmentId: EnvironmentId;
  readonly id: ScheduledTaskId;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly prompt: string;
  readonly at: string;
  readonly attachmentCount: number;
}

const EMPTY_SENDS: ReadonlyArray<ScheduledSend> = [];
const EMPTY_TIMES: ReadonlyMap<string, string> = new Map();

const bySendTime = (left: ScheduledSend, right: ScheduledSend) => left.at.localeCompare(right.at);

const environmentScheduledSendsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
    (result): ReadonlyArray<ScheduledSend> => {
      const tasks = AsyncResult.getOrElse(result, () => null)?.tasks ?? [];
      const sends: ScheduledSend[] = [];
      for (const task of tasks) {
        if (!isPendingScheduledSend(task) || task.nextRunAt === null) continue;
        sends.push({
          environmentId,
          id: task.id,
          threadId: task.threadId,
          projectId: task.projectId,
          title: task.title,
          prompt: task.prompt,
          at: task.nextRunAt,
          attachmentCount: task.attachments?.length ?? 0,
        });
      }
      return sends.length === 0 ? EMPTY_SENDS : sends;
    },
  ).pipe(
    Atom.withEquality<ReadonlyArray<ScheduledSend>>(Equal.equals),
    Atom.withLabel(`mobile-scheduled-sends:${environmentId}`),
  ),
);

/** Every waiting send on environments that support one-time tasks, soonest first. */
export const scheduledSendsAtom = Atom.make((get): ReadonlyArray<ScheduledSend> => {
  const sends: ScheduledSend[] = [];
  for (const [environmentId, config] of get(environmentServerConfigsAtom)) {
    if (config.environment?.capabilities.oneTimeSchedules !== true) continue;
    sends.push(...get(environmentScheduledSendsAtom(environmentId)));
  }
  return sends.length === 0 ? EMPTY_SENDS : sends.sort(bySendTime);
}).pipe(
  Atom.withEquality<ReadonlyArray<ScheduledSend>>(Equal.equals),
  Atom.withLabel("mobile-scheduled-sends"),
);

/** The sends that will start a new thread. */
export const scheduledNewThreadSendsAtom = Atom.map(scheduledSendsAtom, (sends) => {
  const fresh = sends.filter((send) => send.threadId === null);
  return fresh.length === 0 ? EMPTY_SENDS : fresh;
}).pipe(Atom.withLabel("mobile-scheduled-new-thread-sends"));

/** The soonest send time per `environmentId:threadId`. */
export const scheduledSendTimesAtom = Atom.map(scheduledSendsAtom, (sends) => {
  const times = new Map<string, string>();
  for (const send of sends) {
    if (send.threadId === null) continue;
    const key = `${send.environmentId}:${send.threadId}`;
    const current = times.get(key);
    if (current === undefined || send.at < current) times.set(key, send.at);
  }
  return times.size === 0 ? EMPTY_TIMES : times;
}).pipe(Atom.withLabel("mobile-scheduled-send-times"));
