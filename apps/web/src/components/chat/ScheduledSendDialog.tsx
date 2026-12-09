import {
  isScheduleSendTimeValid,
  rescheduleSendInput,
} from "@t3tools/client-runtime/schedule-send";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { FileIcon, ImageIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { m as messages } from "../../i18n/messages";
import type { ScheduledSendEntry } from "../../state/scheduledSends";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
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
import { toastManager } from "../ui/toast";
import { ScheduleTimePicker } from "./ScheduleTimePicker";

const FORM_ID = "scheduled-send-reschedule-form";

/**
 * Fork: a "Send at…" message that is waiting. Shows what will be sent and when, and can
 * send it now, move it, or delete it.
 */
export function ScheduledSendDialog({
  entry,
  onClose,
}: {
  entry: ScheduledSendEntry | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {entry ? <ScheduledSendDialogBody entry={entry} onClose={onClose} /> : null}
    </Dialog>
  );
}

function ScheduledSendDialogBody({
  entry,
  onClose,
}: {
  entry: ScheduledSendEntry;
  onClose: () => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { task, environmentId } = entry;
  const [busy, setBusy] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [customValid, setCustomValid] = useState(true);
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled send reschedule",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled send now",
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled send delete",
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const navigate = useNavigate();
  const runAt = new Date(task.nextRunAt);
  const fullFormat = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const attachments = task.attachments ?? [];

  const reportFailure = (title: string, error: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : String(error),
    });

  /** Runs one command; true when it succeeded. */
  const act = async <A,>(
    title: string,
    command: () => Promise<
      { readonly _tag: "Success"; readonly value: A } | { readonly _tag: "Failure" }
    >,
  ): Promise<boolean> => {
    const result = await command();
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result as never)) {
      reportFailure(title, squashAtomCommandFailure(result as never));
    }
    return false;
  };

  const sendNow = async () => {
    if (busy) return;
    setBusy(true);
    await (async () => {
      const sent = await act(gt`Could not send the message`, () =>
        runTaskNow({ environmentId, input: { id: task.id } }),
      );
      if (!sent) return;
      // A run before the chosen time does not use up a one-time task, so remove it.
      await act(gt`Sent, but the schedule is still listed`, () =>
        deleteTask({ environmentId, input: { id: task.id } }),
      );
      toastManager.add({ type: "success", title: gt`Message sent` });
      onClose();
    })().finally(() => setBusy(false));
  };

  const reschedule = async (at: Date) => {
    if (busy) return;
    if (!isScheduleSendTimeValid(at, new Date())) {
      toastManager.add({ type: "error", title: gt`Pick a time in the future` });
      return;
    }
    setBusy(true);
    await (async () => {
      const moved = await act(gt`Could not change the time`, () =>
        upsertTask({ environmentId, input: rescheduleSendInput(task, at) }),
      );
      if (!moved) return;
      toastManager.add({
        type: "success",
        title: gt`Time changed`,
        description: gt`Sends ${{ time: fullFormat.format(at) }}.`,
      });
      onClose();
    })().finally(() => setBusy(false));
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    await (async () => {
      const removed = await act(gt`Could not delete the message`, () =>
        deleteTask({ environmentId, input: { id: task.id } }),
      );
      if (!removed) return;
      toastManager.add({ type: "success", title: gt`Scheduled message deleted` });
      onClose();
    })().finally(() => setBusy(false));
  };

  return (
    <DialogPopup className="max-w-lg" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>
          <T>Scheduled message</T>
        </DialogTitle>
        <DialogDescription>
          {task.threadId === null ? (
            <T>
              Starts a new thread <Var>{fullFormat.format(runAt)}</Var> (
              <ScheduledRelativeLabel value={task.nextRunAt} />
              ).
            </T>
          ) : (
            <T>
              Sends to its thread <Var>{fullFormat.format(runAt)}</Var> (
              <ScheduledRelativeLabel value={task.nextRunAt} />
              ).
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
            <p className="max-h-60 overflow-y-auto text-sm whitespace-pre-wrap text-foreground/90">
              {task.prompt}
            </p>
            {attachments.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5">
                {attachments.map((attachment) => (
                  <li
                    key={attachment.id}
                    className="flex max-w-48 items-center gap-1 rounded-md bg-background/80 px-1.5 py-0.5 text-xs text-muted-foreground"
                  >
                    {attachment.type === "image" ? (
                      <ImageIcon aria-hidden="true" className="size-3 shrink-0" />
                    ) : (
                      <FileIcon aria-hidden="true" className="size-3 shrink-0" />
                    )}
                    <span className="truncate">{attachment.name}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          {rescheduling ? (
            <ScheduleTimePicker
              formId={FORM_ID}
              disabled={busy}
              initial={runAt}
              onPick={(at) => void reschedule(at)}
              onCustomValidChange={setCustomValid}
            />
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        {rescheduling ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setRescheduling(false)}
            >
              <T>Back</T>
            </Button>
            <Button type="submit" form={FORM_ID} disabled={busy || !customValid}>
              <T>Move to this time</T>
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => void remove()}
            >
              <T>Delete</T>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => copyToClipboard(task.prompt, undefined)}
            >
              {isCopied ? <T>Copied</T> : <T>Copy text</T>}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setRescheduling(true)}
            >
              <T>Change time</T>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                onClose();
                void navigate({
                  to: "/settings/scheduled-tasks",
                  search: { environmentId, taskId: task.id },
                });
              }}
            >
              <T context="verb, edit the scheduled message">Edit</T>
            </Button>
            <Button type="button" disabled={busy} onClick={() => void sendNow()}>
              <T>Send now</T>
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogPopup>
  );
}
