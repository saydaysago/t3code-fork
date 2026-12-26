import { useAtomValue } from "@effect/atom-react";
import { isPendingScheduledSend } from "@t3tools/client-runtime/schedule-send";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Atom from "effect/reactivity/Atom";
import { createContext, useContext } from "react";

import { useEnvironment } from "./environments";
import { environmentQueryDataAtom } from "./query";
import { serverEnvironment } from "./server";

/**
 * Fork: one-time tasks still waiting to send ("Send at…"). The sidebar lists them and
 * marks the threads they will send to; a thread shows its own above the composer.
 */

export interface ScheduledSendEntry {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask & { readonly nextRunAt: string };
}

const EMPTY_ENTRIES: ReadonlyArray<ScheduledSendEntry> = [];

const bySendTime = (left: ScheduledSendEntry, right: ScheduledSendEntry) =>
  left.task.nextRunAt.localeCompare(right.task.nextRunAt);

function pendingEntries(
  environmentId: EnvironmentId,
  tasks: ReadonlyArray<ScheduledTask>,
): ReadonlyArray<ScheduledSendEntry> {
  const entries: ScheduledSendEntry[] = [];
  for (const task of tasks) {
    if (isPendingScheduledSend(task) && task.nextRunAt !== null) {
      entries.push({ environmentId, task: { ...task, nextRunAt: task.nextRunAt } });
    }
  }
  return entries.length === 0 ? EMPTY_ENTRIES : entries.toSorted(bySendTime);
}

/** One environment's scheduled sends, soonest first, kept live by its task subscription. */
const environmentScheduledSendsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(
    environmentQueryDataAtom(serverEnvironment.scheduledTasksLive({ environmentId, input: {} })),
    (data) => (data === null ? EMPTY_ENTRIES : pendingEntries(environmentId, data.tasks)),
  ).pipe(Atom.withLabel(`web-scheduled-sends:${environmentId}`)),
);

/** Several environments' scheduled sends, keyed by their ids joined with newlines. */
const scheduledSendsAtom = Atom.family((idsKey: string) => {
  const ids = idsKey === "" ? [] : (idsKey.split("\n") as EnvironmentId[]);
  return Atom.make((get) => {
    const all = ids.flatMap((environmentId) => get(environmentScheduledSendsAtom(environmentId)));
    return all.length === 0 ? EMPTY_ENTRIES : all.toSorted(bySendTime);
  }).pipe(Atom.withLabel(`web-scheduled-sends-all:${idsKey}`));
});

const emptySendsAtom = Atom.make(EMPTY_ENTRIES);

const EMPTY_SEND_TIMES: ReadonlyMap<string, string> = new Map();

/** The soonest send time per thread key, for threads that have a send waiting. */
function scheduledSendAtByThreadKey(
  entries: ReadonlyArray<ScheduledSendEntry>,
): ReadonlyMap<string, string> {
  const byKey = new Map<string, string>();
  for (const entry of entries) {
    if (entry.task.threadId === null) continue;
    const key = scopedThreadKey(scopeThreadRef(entry.environmentId, entry.task.threadId));
    const current = byKey.get(key);
    if (current === undefined || entry.task.nextRunAt < current) {
      byKey.set(key, entry.task.nextRunAt);
    }
  }
  return byKey.size === 0 ? EMPTY_SEND_TIMES : byKey;
}

/** Send times by thread key; the same map until the sends change, so rows stay put. */
const scheduledSendTimesAtom = Atom.family((idsKey: string) =>
  Atom.map(scheduledSendsAtom(idsKey), scheduledSendAtByThreadKey).pipe(
    Atom.withLabel(`web-scheduled-send-times:${idsKey}`),
  ),
);

const environmentIdsKey = (environmentIds: ReadonlyArray<EnvironmentId>) =>
  environmentIds.toSorted().join("\n");

/**
 * Every scheduled send on these environments, soonest first. Pass only environments that
 * support one-time tasks; older servers have no task subscription.
 */
export function useScheduledSends(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<ScheduledSendEntry> {
  return useAtomValue(scheduledSendsAtom(environmentIdsKey(environmentIds)));
}

/** The soonest send time per thread key on these environments. */
export function useScheduledSendTimes(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyMap<string, string> {
  return useAtomValue(scheduledSendTimesAtom(environmentIdsKey(environmentIds)));
}

/** The sends waiting for one thread, soonest first. */
export function useThreadScheduledSends(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<ScheduledSendEntry> {
  const supported =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.oneTimeSchedules === true;
  const sends = useAtomValue(
    supported ? environmentScheduledSendsAtom(environmentId) : emptySendsAtom,
  );
  return sends.filter((entry) => entry.task.threadId === threadId);
}

/** Send times by thread key, provided by the sidebar for its rows. */
export const ScheduledSendTimesContext =
  createContext<ReadonlyMap<string, string>>(EMPTY_SEND_TIMES);

/** When a thread's next scheduled message sends, or null; read inside the sidebar. */
export function useThreadScheduledSendAt(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string | null {
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  return useContext(ScheduledSendTimesContext).get(key) ?? null;
}
