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
import { msg, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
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
  /** Why the current draft cannot be scheduled, such as attachments; null when it can. */
  readonly blockedReason: string | null;
  readonly readPrompt: () => string;
  /** Clears the draft once its schedule saved, if the draft still holds `prompt`. */
  readonly onScheduled: (prompt: string) => void;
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
  const timeFormat = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  const canStart = (prompt: string) => {
    if (!input.available) {
      Dialog.alert(
        gt`Can't schedule here`,
        gt`Scheduling works in a thread that has started, on an environment that supports one-time tasks.`,
      );
      return false;
    }
    if (input.blockedReason !== null) {
      Dialog.alert(gt`Can't schedule this message`, input.blockedReason);
      return false;
    }
    return prompt.trim().length > 0;
  };

  const schedule = async (prompt: string, at: Date) => {
    if (pending) return;
    if (!isScheduleSendTimeValid(at, new Date())) {
      Dialog.alert(gt`Pick a time in the future`);
      return;
    }
    setPending(true);
    const result = await upsert({
      environmentId: input.thread.environmentId,
      input: buildScheduleSendInput({
        thread: input.thread,
        prompt,
        at,
        creationSource: "mobile",
      }),
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(gt`Could not schedule the message`, String(squashAtomCommandFailure(result)));
      }
      return;
    }
    input.onScheduled(prompt.trim());
    Dialog.alert(gt`Message scheduled`, gt`Sends ${{ time: timeFormat.format(at) }}.`);
  };

  /** Opens the date picker, then the time picker, preset to the next 4 AM. */
  const startPicker = (prompt: string) => {
    if (!canStart(prompt)) return;
    const now = new Date();
    const initial = scheduleSendQuickPicks(now).find((pick) => pick.id === "next_4am")?.at ?? now;
    setPicker({ phase: "date", prompt: prompt.trim(), value: initial, openedAt: now });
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
    if (pick) void schedule(prompt, pick.at);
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
          void schedule(picker.prompt, at);
        }}
      />
    );

  return { menuAction, onMenuAction, startPicker, pickerElement, pending };
}
