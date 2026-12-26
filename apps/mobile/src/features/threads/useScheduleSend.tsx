import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  buildScheduleSendInput,
  isScheduleSendTimeValid,
  scheduleSendQuickPicks,
  type ScheduleSendQuickPickId,
  type ScheduleSendThread,
} from "@t3tools/client-runtime/schedule-send";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { MenuAction } from "@react-native-menu/menu";
import type {
  ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import { msg, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { prepareTurnAttachments } from "../../lib/attachmentUpload";
import type { DraftComposerAttachment } from "../../lib/composerImages";
import { uploadComposerAttachmentShared } from "../../state/composer-attachment-uploads";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Menu action ids; quick picks carry their id after the prefix. */
export const SCHEDULE_SEND_ACTION_PREFIX = "schedule-send:";
const PICK_TIME_ACTION = `${SCHEDULE_SEND_ACTION_PREFIX}pick`;

const QUICK_PICK_LABEL = {
  in_1h: msg("In 1 hour"),
  in_3h: msg("In 3 hours"),
  tonight_11pm: msg("Tonight, 11 PM"),
  next_4am: msg("4 AM"),
  tomorrow_9am: msg("Tomorrow, 9 AM"),
} as const satisfies Record<ScheduleSendQuickPickId, unknown>;

type PickerState = {
  readonly phase: "date" | "time";
  readonly prompt: string;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly value: Date;
  readonly openedAt: Date;
} | null;

/** Menu order; times are worked out when a pick is chosen, so a long-open composer stays right. */
const QUICK_PICK_ORDER: ReadonlyArray<ScheduleSendQuickPickId> = [
  "in_1h",
  "in_3h",
  "tonight_11pm",
  "next_4am",
  "tomorrow_9am",
];

/**
 * Fork: "Send at…" on mobile. Long-press Send for quick picks, or `/schedule` (and "Pick a
 * time…") for the system date and time pickers. Saves a one-time task bound to the thread.
 */
export function useScheduleSend(input: {
  readonly thread: ScheduleSendThread;
  readonly available: boolean;
  /** Why the current draft cannot be scheduled, such as context chips; null when it can. */
  readonly blockedReason: string | null;
  readonly readPrompt: () => string;
  readonly readAttachments: () => ReadonlyArray<DraftComposerAttachment>;
  /** Clears the draft once its schedule saved, if the draft still holds this prompt and files. */
  readonly onScheduled: (
    prompt: string,
    attachments: ReadonlyArray<DraftComposerAttachment>,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [picker, setPicker] = useState<PickerState>(null);
  const [pending, setPending] = useState(false);
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "schedule send",
    reportFailure: false,
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "schedule send rollback",
    reportFailure: false,
  });
  const timeFormat = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  /** Uploads the draft's files, the way a send does; null when they could not be uploaded. */
  const uploadAttachments = async (
    attachments: ReadonlyArray<DraftComposerAttachment>,
  ): Promise<ReadonlyArray<ChatAttachment> | null> => {
    if (attachments.length === 0) return [];
    const environmentId = input.thread.environmentId;
    const prepared = await Effect.runPromise(
      prepareTurnAttachments({
        environmentId,
        attachments,
        supportsImageUploads: true,
        uploadAttachment: (attachment) => uploadComposerAttachmentShared(environmentId, attachment),
      }).pipe(Effect.result),
    );
    if (prepared._tag === "Failure") {
      Dialog.alert(gt`Could not upload the attachments`, prepared.failure.message);
      return null;
    }
    if (prepared.success.status !== "ready") return null;
    // Scheduled messages keep server copies, so every file must be an uploaded reference.
    const uploaded = prepared.success.attachments.filter(
      (attachment): attachment is ChatImageAttachment | ChatFileAttachment => "id" in attachment,
    );
    if (uploaded.length !== attachments.length) {
      Dialog.alert(gt`Could not upload the attachments`, gt`Attach them again, then try again.`);
      return null;
    }
    return uploaded;
  };

  const canStart = (prompt: string) => {
    if (!input.available) {
      Dialog.alert(
        gt`Can't schedule here`,
        gt`This environment does not support one-time scheduled tasks.`,
      );
      return false;
    }
    if (input.blockedReason !== null) {
      Dialog.alert(gt`Can't schedule this message`, input.blockedReason);
      return false;
    }
    return prompt.trim().length > 0;
  };

  const saveSchedule = async (
    prompt: string,
    draftAttachments: ReadonlyArray<DraftComposerAttachment>,
    at: Date,
  ): Promise<boolean> => {
    const attachments = await uploadAttachments(draftAttachments);
    if (attachments === null) return false;
    const environmentId = input.thread.environmentId;
    const result = await upsert({
      environmentId,
      input: buildScheduleSendInput({
        thread: input.thread,
        prompt,
        at,
        creationSource: "mobile",
        attachments,
      }),
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(gt`Could not schedule the message`, String(squashAtomCommandFailure(result)));
      }
      return false;
    }
    // An older server drops the files without saying so; don't send the text alone.
    if (attachments.length > 0 && (result.value.task.attachments?.length ?? 0) === 0) {
      await deleteTask({ environmentId, input: { id: result.value.task.id } });
      Dialog.alert(
        gt`Could not schedule the attachments`,
        gt`Update T3 Code on the server to schedule images and files.`,
      );
      return false;
    }
    return true;
  };

  const schedule = async (
    prompt: string,
    attachments: ReadonlyArray<DraftComposerAttachment>,
    at: Date,
  ) => {
    if (pending) return;
    if (!isScheduleSendTimeValid(at, new Date())) {
      Dialog.alert(gt`Pick a time in the future`);
      return;
    }
    setPending(true);
    const saved = await saveSchedule(prompt, attachments, at);
    setPending(false);
    if (!saved) return;
    input.onScheduled(prompt.trim(), attachments);
    Dialog.alert(gt`Message scheduled`, gt`Sends ${{ time: timeFormat.format(at) }}.`);
  };

  /** Opens the date picker, then the time picker, preset to the next 4 AM. */
  const startPicker = (prompt: string) => {
    if (!canStart(prompt)) return;
    const now = new Date();
    const initial = scheduleSendQuickPicks(now).find((pick) => pick.id === "next_4am")?.at ?? now;
    setPicker({
      phase: "date",
      prompt: prompt.trim(),
      attachments: input.readAttachments(),
      value: initial,
      openedAt: now,
    });
  };

  const menuAction: MenuAction = {
    id: `${SCHEDULE_SEND_ACTION_PREFIX}menu`,
    title: gt`Send at…`,
    image: Platform.select({ ios: "alarm", default: undefined }),
    subactions: [
      ...QUICK_PICK_ORDER.map((id) => ({
        id: `${SCHEDULE_SEND_ACTION_PREFIX}${id}`,
        title: m(QUICK_PICK_LABEL[id]),
      })),
      { id: PICK_TIME_ACTION, title: gt`Pick a time…` },
    ],
  };

  /** Handles a menu action id; false when it is not a schedule-send action. */
  const onMenuAction = (id: string): boolean => {
    if (!id.startsWith(SCHEDULE_SEND_ACTION_PREFIX)) return false;
    const prompt = input.readPrompt();
    if (id === PICK_TIME_ACTION) {
      startPicker(prompt);
      return true;
    }
    if (!canStart(prompt)) return true;
    const pick = scheduleSendQuickPicks(new Date()).find(
      (entry) => `${SCHEDULE_SEND_ACTION_PREFIX}${entry.id}` === id,
    );
    if (pick) void schedule(prompt, input.readAttachments(), pick.at);
    else Dialog.alert(gt`That time has passed`, gt`Pick another time.`);
    return true;
  };

  const pickerElement =
    picker === null ? null : (
      <DateTimePicker
        key={picker.phase}
        value={picker.value}
        mode={picker.phase}
        minimumDate={picker.phase === "date" ? picker.openedAt : undefined}
        display="default"
        onDismiss={() => setPicker(null)}
        onValueChange={(_, selected) => {
          if (picker.phase === "date") {
            const value = new Date(picker.value);
            value.setFullYear(selected.getFullYear(), selected.getMonth(), selected.getDate());
            setPicker({ ...picker, phase: "time", value });
            return;
          }
          const at = new Date(picker.value);
          at.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
          setPicker(null);
          void schedule(picker.prompt, picker.attachments, at);
        }}
      />
    );

  return { menuAction, onMenuAction, startPicker, pickerElement, pending };
}
