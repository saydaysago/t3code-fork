// oxlint-disable effecttsgo/global-date -- "Send at…" works in the device's local calendar, like the native date pickers.
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ScheduledTask, ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";

/**
 * Fork: "Send at…" turns the composer draft into a one-time scheduled task bound to the
 * thread, so the server sends it there at the chosen time even while every client is closed.
 */

export type ScheduleSendQuickPickId =
  | "in_1h"
  | "in_3h"
  | "tonight_11pm"
  | "next_4am"
  | "tomorrow_9am";

export interface ScheduleSendQuickPick {
  readonly id: ScheduleSendQuickPickId;
  readonly at: Date;
}

/** Times this soon are refused, so a run never lands in the past by the time the server saves it. */
const SCHEDULE_SEND_MIN_LEAD_MS = 60_000;

function atLocalTime(base: Date, dayOffset: number, hours: number): Date {
  const at = new Date(base);
  at.setDate(at.getDate() + dayOffset);
  at.setHours(hours, 0, 0, 0);
  return at;
}

/** Quick picks for the "Send at…" menu, in time order, each at least a few minutes away. */
export function scheduleSendQuickPicks(now: Date): ScheduleSendQuickPick[] {
  const soon = now.getTime() + 5 * 60_000;
  const next4am = atLocalTime(now, 0, 4);
  if (next4am.getTime() <= soon) next4am.setDate(next4am.getDate() + 1);
  const picks: ScheduleSendQuickPick[] = [
    { id: "in_1h", at: new Date(now.getTime() + 60 * 60_000) },
    { id: "in_3h", at: new Date(now.getTime() + 3 * 60 * 60_000) },
    { id: "tonight_11pm", at: atLocalTime(now, 0, 23) },
    { id: "next_4am", at: next4am },
    { id: "tomorrow_9am", at: atLocalTime(now, 1, 9) },
  ];
  return picks
    .filter((pick) => pick.at.getTime() > soon)
    .sort((left, right) => left.at.getTime() - right.at.getTime());
}

/** True when `at` is far enough ahead to schedule. */
export function isScheduleSendTimeValid(at: Date, now: Date): boolean {
  return Number.isFinite(at.getTime()) && at.getTime() - now.getTime() >= SCHEDULE_SEND_MIN_LEAD_MS;
}

/** `YYYY-MM-DDTHH:MM` in local time, the value format of `<input type="datetime-local">`. */
export function toLocalDateTimeInputValue(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** Reads a `datetime-local` value as local time; null when it is empty or invalid. */
export function fromLocalDateTimeInputValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hours, minutes] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const at = new Date(year, month - 1, day, hours, minutes, 0, 0);
  return at.getFullYear() === year && at.getMonth() === month - 1 && at.getDate() === day
    ? at
    : null;
}

const TITLE_MAX = 60;

/** Task title: the first line of the prompt, shortened. The prompt is never blank. */
export function scheduleSendTitle(prompt: string): string {
  const firstLine =
    prompt
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const shortened =
    firstLine.length > TITLE_MAX ? `${firstLine.slice(0, TITLE_MAX - 1).trimEnd()}…` : firstLine;
  return shortened;
}

export interface ScheduleSendThread {
  readonly environmentId: EnvironmentId;
  /** Null when scheduling from a new draft thread; the server starts a fresh thread at `at`. */
  readonly id: ThreadId | null;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Used when `id` is null; bound threads always run in their own workspace. */
  readonly workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
}

/** The scheduled-task save that sends `prompt` once at `at` (into `thread`, or a new thread if draft). */
export function buildScheduleSendInput(input: {
  readonly thread: ScheduleSendThread;
  readonly prompt: string;
  readonly at: Date;
  readonly creationSource: OrchestrationV2CreationSource;
  /** Uploaded files to send with the message; the server keeps its own copies. */
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}): ScheduledTaskUpsertInput {
  const prompt = input.prompt.trim();
  const isNewThread = input.thread.id === null;
  return {
    title: scheduleSendTitle(prompt),
    prompt,
    enabled: true,
    schedule: { type: "once", runAt: input.at.toISOString() },
    projectId: input.thread.projectId,
    threadId: input.thread.id,
    threadMode: isNewThread ? "new_thread" : "continue",
    workspaceStrategy: isNewThread
      ? (input.thread.workspaceStrategy ?? { type: "root" })
      : { type: "root" },
    modelSelection: input.thread.modelSelection,
    runtimeMode: input.thread.runtimeMode,
    interactionMode: input.thread.interactionMode,
    creationSource: input.creationSource,
    // Left out when empty, so servers without attachment support accept the save.
    ...(input.attachments !== undefined && input.attachments.length > 0
      ? { attachments: input.attachments }
      : {}),
  };
}

/**
 * A one-time task still waiting to send: what the sidebar shows as a scheduled send.
 * Recurring automations are left out; they are not a message the user is holding.
 */
export function isPendingScheduledSend(
  task: Pick<ScheduledTask, "enabled" | "schedule" | "nextRunAt">,
): boolean {
  return task.enabled && task.schedule.type === "once" && task.nextRunAt !== null;
}

/** The save that moves a scheduled send to `at`, keeping everything else, files included. */
export function rescheduleSendInput(task: ScheduledTask, at: Date): ScheduledTaskUpsertInput {
  return {
    id: task.id,
    requireExisting: true,
    title: task.title,
    prompt: task.prompt,
    enabled: true,
    schedule: { type: "once", runAt: at.toISOString() },
    projectId: task.projectId,
    threadId: task.threadId,
    ...(task.threadMode === undefined ? {} : { threadMode: task.threadMode }),
    workspaceStrategy: task.workspaceStrategy,
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
  };
}
