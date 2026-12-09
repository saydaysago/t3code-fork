import { T, useGT, plural, part, Var } from "gt-react";
import { AlarmClockIcon, PaperclipIcon } from "lucide-react";
import { memo, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { markdownProseDirection } from "~/textDirection";
import type { ScheduledSendEntry } from "../../state/scheduledSends";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Fork: the tint of rows that have a "Send at…" message waiting. */
export const scheduledSurfaceClassName = "bg-info/6 hover:bg-info/10";
export const scheduledIconClassName = "size-3.5 shrink-0 text-info-foreground";

/** Now, to the minute; the minute tick is UTC without a zone mark. */
function useNowDate(): Date {
  return new Date(`${useNowMinute()}:00Z`);
}

/** Time only for today, else the weekday too; a week or more out adds the date. */
export function formatScheduledSendTime(at: Date, now: Date, locale: string | undefined): string {
  const sameDay = at.toDateString() === now.toDateString();
  const withinWeek = at.getTime() - now.getTime() < 6 * 24 * 60 * 60_000;
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay ? {} : withinWeek ? { weekday: "short" } : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/** The alarm clock and send time a thread row shows while it has a message waiting. */
export function ScheduledSendBadge(props: { at: string; className?: string }) {
  const locale = useFormattingLocale();
  const at = new Date(props.at);
  const label = formatScheduledSendTime(at, useNowDate(), locale);
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          className={cn(
            "inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-info-foreground tabular-nums",
            props.className,
          )}
        />
      }
      label={
        <T>
          Scheduled message sends <Var>{label}</Var>
        </T>
      }
    >
      <AlarmClockIcon aria-hidden className="size-3 shrink-0" />
      {label}
    </SharedTooltipTrigger>
  );
}

/**
 * A scheduled message that will start a new thread. It has no thread row yet, so the
 * sidebar lists it with its project's threads.
 */
export const SidebarScheduledSendRow = memo(function SidebarScheduledSendRow(props: {
  entry: ScheduledSendEntry;
  variant: "card" | "folder";
  project: ProjectFaviconProject | null;
  projectIconFallbacks: ReadonlyArray<ProjectFaviconProject>;
  projectDisplayName: string | null;
  navigationParent?: string | undefined;
  onOpen: (entry: ScheduledSendEntry) => void;
}) {
  const { entry, onOpen } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  const at = new Date(entry.task.nextRunAt);
  const timeLabel = formatScheduledSendTime(at, useNowDate(), locale);
  const title = entry.task.title;
  const attachmentCount = entry.task.attachments?.length ?? 0;
  const label = gt`Scheduled message: ${title}, sends ${timeLabel}`;
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(entry);
    }
  };
  const attachmentsBadge =
    attachmentCount > 0 ? (
      <span
        className="inline-flex shrink-0 items-center gap-0.5 text-xs text-secondary-label"
        aria-label={gt`${plural(
          { count: attachmentCount },
          {
            one: part`${{ count: attachmentCount }} attachment`,
            other: part`${{ count: attachmentCount }} attachments`,
          },
        )}`}
      >
        <PaperclipIcon aria-hidden className="size-3" />
        {attachmentCount}
      </span>
    ) : null;
  const surface = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left text-sidebar-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    scheduledSurfaceClassName,
  );

  if (props.variant === "folder") {
    return (
      <li className="list-none">
        <div
          role="button"
          tabIndex={0}
          data-sidebar-row={`scheduled-send:${entry.task.id}`}
          data-sidebar-parent={props.navigationParent}
          data-testid="sidebar-scheduled-send-row"
          aria-label={label}
          className={cn(surface, "flex h-9 items-center gap-2 ps-9 pe-2.5")}
          onClick={() => onOpen(entry)}
          onKeyDown={handleKeyDown}
        >
          <AlarmClockIcon aria-hidden className={scheduledIconClassName} />
          <span
            className="min-w-0 flex-1 truncate text-sm text-foreground/90"
            dir={markdownProseDirection(title)}
          >
            {title}
          </span>
          {attachmentsBadge}
          <span className="shrink-0 text-xs font-medium text-info-foreground tabular-nums">
            {timeLabel}
          </span>
        </div>
      </li>
    );
  }

  return (
    <li className="list-none py-0.5">
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={`scheduled-send:${entry.task.id}`}
        data-testid="sidebar-scheduled-send-row"
        aria-label={label}
        className={surface}
        onClick={() => onOpen(entry)}
        onKeyDown={handleKeyDown}
      >
        <div className="relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            <AlarmClockIcon aria-hidden className={scheduledIconClassName} />
            {props.project ? (
              <ProjectFavicon
                project={props.project}
                fallbackProjects={props.projectIconFallbacks}
                className="size-4 shrink-0"
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-secondary-label">
              {props.projectDisplayName}
            </span>
            {attachmentsBadge}
            <span className="ml-auto shrink-0 text-xs font-medium text-info-foreground tabular-nums">
              {timeLabel}
            </span>
          </div>
          <div
            className="mt-0.5 truncate text-start text-sm font-medium text-foreground/90"
            dir={markdownProseDirection(title)}
          >
            {title}
          </div>
        </div>
      </div>
    </li>
  );
});
