import {
  buildScheduleSendInput,
  isScheduleSendTimeValid,
  type ScheduleSendThread,
} from "@t3tools/client-runtime/schedule-send";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages } from "gt-react";
import { FileIcon, ImageIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  ComposerThreadTarget,
} from "../../composerDraftStore";
import {
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
} from "../../lib/attachmentUploadQueue";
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
import { toastManager } from "../ui/toast";
import { ScheduleTimePicker } from "./ScheduleTimePicker";

export interface ScheduleSendRequest {
  readonly thread: ScheduleSendThread;
  readonly prompt: string;
  /** The draft's images and files; the dialog waits for their uploads before saving. */
  readonly attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
  readonly draftTarget: ComposerThreadTarget;
}

const FORM_ID = "schedule-send-form";

/**
 * Fork: "Send at…" for the composer draft. Saves a one-time scheduled task; the server
 * sends the message, with its files, at the chosen time.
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
  const messages = useMessages();
  const locale = useFormattingLocale();
  const [pending, setPending] = useState(false);
  const [customValid, setCustomValid] = useState(true);
  const environment = useEnvironment(request.thread.environmentId);
  const supportsOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true;
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "schedule send",
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "schedule send rollback",
    reportFailure: false,
  });
  const fullFormat = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  const fail = (title: string, description?: string) =>
    toastManager.add({
      type: "error",
      title,
      ...(description === undefined ? {} : { description }),
    });

  /** The draft's uploads as message attachments, or null when one is not ready. */
  const uploadedAttachments = async (): Promise<ReadonlyArray<ChatAttachment> | null> => {
    if (request.attachments.length === 0) return [];
    await refreshExpiredAttachmentUploads({
      environmentId: request.thread.environmentId,
      images: request.attachments,
      draftTarget: request.draftTarget,
    });
    return getUploadedAttachments({
      environmentId: request.thread.environmentId,
      images: request.attachments,
    });
  };

  const schedule = async (at: Date) => {
    if (pending) return;
    if (!supportsOnce) {
      fail(
        gt`Can't schedule here`,
        gt`This environment runs an older T3 Code without one-time tasks.`,
      );
      return;
    }
    if (!isScheduleSendTimeValid(at, new Date())) {
      fail(gt`Pick a time in the future`);
      return;
    }
    setPending(true);
    await (async () => {
      const attachments = await uploadedAttachments();
      if (attachments === null) {
        fail(
          gt`Attachments aren't ready`,
          gt`Wait for the uploads to finish, or remove the ones that failed, then schedule again.`,
        );
        return;
      }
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
          attachments,
        }),
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          fail(
            gt`Could not schedule the message`,
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : String(error),
          );
        }
        return;
      }
      // A server without attachment support drops them silently; don't send the text alone.
      if (attachments.length > 0 && (result.value.task.attachments?.length ?? 0) === 0) {
        await deleteTask({
          environmentId: request.thread.environmentId,
          input: { id: result.value.task.id },
        });
        fail(
          gt`Could not schedule the attachments`,
          gt`Update T3 Code on the server to schedule images and files.`,
        );
        return;
      }
      toastManager.add({
        type: "success",
        title: gt`Message scheduled`,
        description: gt`Sends ${{ time: fullFormat.format(at) }}. It shows in the sidebar until then.`,
      });
      onScheduled(request);
      onClose();
    })().finally(() => setPending(false));
  };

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
          <div className="space-y-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
            <p className="line-clamp-3 text-sm whitespace-pre-wrap text-muted-foreground">
              {request.prompt.trim()}
            </p>
            {request.attachments.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5">
                {request.attachments.map((attachment) => (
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
          <ScheduleTimePicker
            formId={FORM_ID}
            disabled={pending}
            onPick={(at) => void schedule(at)}
            onCustomValidChange={setCustomValid}
          />
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" form={FORM_ID} disabled={pending || !customValid}>
          {pending ? <T>Scheduling…</T> : <T>Schedule</T>}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
