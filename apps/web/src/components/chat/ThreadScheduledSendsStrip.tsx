import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { AlarmClockIcon, PaperclipIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadScheduledSends, type ScheduledSendEntry } from "../../state/scheduledSends";
import { formatScheduledSendTime } from "../sidebar/SidebarScheduledSends";
import { Button } from "../ui/button";
import { ScheduledSendDialog } from "./ScheduledSendDialog";

/**
 * Fork: above the composer, the "Send at…" messages waiting for this thread, so the
 * thread shows what it will receive and when.
 */
export function ThreadScheduledSendsStrip(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const nowMinute = useNowMinute();
  const sends = useThreadScheduledSends(props.environmentId, props.threadId);
  const [open, setOpen] = useState<ScheduledSendEntry | null>(null);
  if (sends.length === 0) return null;
  const now = new Date(`${nowMinute}:00Z`);
  return (
    <>
      <ul className="mb-2 flex flex-col gap-1" aria-label={gt`Scheduled messages`}>
        {sends.map((entry) => {
          const time = formatScheduledSendTime(new Date(entry.task.nextRunAt), now, locale);
          const files = entry.task.attachments?.length ?? 0;
          return (
            <li
              key={entry.task.id}
              className="flex min-w-0 items-center gap-2 rounded-lg border border-info/25 bg-info/6 px-3 py-1.5 text-sm"
            >
              <AlarmClockIcon aria-hidden className="size-4 shrink-0 text-info-foreground" />
              <span className="shrink-0 font-medium text-info-foreground tabular-nums">{time}</span>
              <span className="min-w-0 flex-1 truncate text-foreground/80">{entry.task.title}</span>
              {files > 0 ? (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
                  <PaperclipIcon aria-hidden className="size-3" />
                  {files}
                </span>
              ) : null}
              <Button type="button" variant="ghost" size="xs" onClick={() => setOpen(entry)}>
                <T>Manage</T>
              </Button>
            </li>
          );
        })}
      </ul>
      <ScheduledSendDialog entry={open} onClose={() => setOpen(null)} />
    </>
  );
}
