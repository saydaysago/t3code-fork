import {
  buildScheduleSendInput,
  fromLocalDateTimeInputValue,
  isScheduleSendTimeValid,
  scheduleSendQuickPicks,
  toLocalDateTimeInputValue,
  type ScheduleSendQuickPickId,
  type ScheduleSendThread,
} from "@t3tools/client-runtime/schedule-send";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { clampManagedRuntimeMode } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages } from "gt-react";
import { AlarmClockIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { m as messages } from "../../i18n/messages";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";

const QUICK_PICK_LABEL = {
  in_1h: msg("In 1 hour"),
  in_3h: msg("In 3 hours"),
  tonight_11pm: msg("Tonight, 11 PM"),
  next_4am: msg("4 AM"),
  tomorrow_9am: msg("Tomorrow, 9 AM"),
} as const satisfies Record<ScheduleSendQuickPickId, unknown>;

export interface ScheduleSendRequest {
  readonly thread: ScheduleSendThread;
  readonly prompt: string;
}

/**
 * Fork: "Send at…" for the composer draft. Saves a one-time scheduled task bound to the
 * thread; the server sends the message there at the chosen time.
 */
export function ScheduleSendDialog({
  request,
  onClose,
  onScheduled,
}: {
  request: ScheduleSendRequest | null;
  onClose: () => void;
  /** Called after the task saves, so the composer can clear the draft it scheduled. */
  onScheduled: (request: ScheduleSendRequest) => void;
}) {
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {request ? (
        <ScheduleSendDialogBody request={request} onClose={onClose} onScheduled={onScheduled} />
      ) : null}
    </Dialog>
  );
}

function ScheduleSendDialogBody({
  request,
  onClose,
  onScheduled,
}: {
  request: ScheduleSendRequest;
  onClose: () => void;
  onScheduled: (request: ScheduleSendRequest) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [now] = useState(() => new Date());
  const picks = scheduleSendQuickPicks(now);
  const [customValue, setCustomValue] = useState(() =>
    toLocalDateTimeInputValue(picks.find((pick) => pick.id === "next_4am")?.at ?? now),
  );
  const [pending, setPending] = useState(false);
  const environment = useEnvironment(request.thread.environmentId);
  const supportsOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true;
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "schedule send",
  });

  const timeFormat = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  const fullFormat = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  const schedule = async (at: Date) => {
    if (pending) return;
    if (!supportsOnce) {
      toastManager.add({
        type: "error",
        title: gt`Can't schedule here`,
        description: gt`This environment runs an older T3 Code without one-time tasks.`,
      });
      return;
    }
    if (!isScheduleSendTimeValid(at, new Date())) {
      toastManager.add({
        type: "error",
        title: gt`Pick a time in the future`,
      });
      return;
    }
    setPending(true);
    const clampedRuntimeMode =
      clampManagedRuntimeMode(
        environment?.serverConfig?.managedPolicy,
        request.thread.runtimeMode,
      ) ?? request.thread.runtimeMode;
    const result = await upsertTask({
      environmentId: request.thread.environmentId,
      input: buildScheduleSendInput({
        thread: { ...request.thread, runtimeMode: clampedRuntimeMode },
        prompt: request.prompt,
        at,
        creationSource: "web",
      }),
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not schedule the message`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : String(error),
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Message scheduled`,
      description: gt`Sends ${{ time: fullFormat.format(at) }}. Manage it in Settings → Scheduled tasks.`,
    });
    onScheduled(request);
    onClose();
  };

  const customAt = fromLocalDateTimeInputValue(customValue);

  return (
    <DialogPopup className="max-w-md" showCloseButton={!pending}>
      <DialogHeader>
        <DialogTitle>
          <T>Send at…</T>
        </DialogTitle>
        <DialogDescription>
          {request.thread.id === null ? (
            <T>
              The server starts a new thread with this message at the time you pick, even if this
              app is closed.
            </T>
          ) : (
            <T>
              The server sends this message to the thread at the time you pick, even if this app is
              closed.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <p className="line-clamp-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm whitespace-pre-wrap text-muted-foreground">
            {request.prompt.trim()}
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {picks.map((pick) => (
              <Button
                key={pick.id}
                type="button"
                variant="outline"
                size="multiline"
                className="justify-start"
                disabled={pending}
                onClick={() => void schedule(pick.at)}
              >
                <AlarmClockIcon aria-hidden="true" />
                <span className="flex min-w-0 flex-col items-start">
                  <span className="font-medium">{m(QUICK_PICK_LABEL[pick.id])}</span>
                  <span className="text-xs text-muted-foreground">
                    {timeFormat.format(pick.at)}
                  </span>
                </span>
              </Button>
            ))}
          </div>
          <form
            id="schedule-send-form"
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (customAt) void schedule(customAt);
            }}
          >
            <Label htmlFor="schedule-send-at">
              <T>Pick a time</T>
            </Label>
            <Input
              type="datetime-local"
              id="schedule-send-at"
              nativeInput
              className="w-56"
              value={customValue}
              disabled={pending}
              onChange={(event) => setCustomValue(event.target.value)}
            />
          </form>
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          <T>Cancel</T>
        </Button>
        <Button
          type="button"
          disabled={pending || customAt === null}
          onClick={() => {
            if (customAt) void schedule(customAt);
          }}
        >
          {pending ? <T>Scheduling…</T> : <T>Schedule</T>}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
