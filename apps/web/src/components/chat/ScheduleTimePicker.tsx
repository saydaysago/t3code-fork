import {
  fromLocalDateTimeInputValue,
  scheduleSendQuickPicks,
  toLocalDateTimeInputValue,
  type ScheduleSendQuickPickId,
} from "@t3tools/client-runtime/schedule-send";
import { msg, T, useMessages } from "gt-react";
import { AlarmClockIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

const QUICK_PICK_LABEL = {
  in_1h: msg("In 1 hour"),
  in_3h: msg("In 3 hours"),
  tonight_11pm: msg("Tonight, 11 PM"),
  next_4am: msg("4 AM"),
  tomorrow_9am: msg("Tomorrow, 9 AM"),
} as const satisfies Record<ScheduleSendQuickPickId, unknown>;

/**
 * Fork: the "Send at…" time choices. Quick picks act at once; the date and time field
 * acts through the form `formId`, so a dialog footer button can submit it.
 */
export function ScheduleTimePicker({
  formId,
  disabled,
  initial,
  onPick,
  onCustomValidChange,
}: {
  formId: string;
  disabled: boolean;
  /** Preset for the date and time field; the next 4 AM when absent. */
  initial?: Date | undefined;
  onPick: (at: Date) => void;
  /** Reports whether the field holds a usable date and time. */
  onCustomValidChange?: (valid: boolean) => void;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const [now] = useState(() => new Date());
  const picks = scheduleSendQuickPicks(now);
  const [customValue, setCustomValue] = useState(() =>
    toLocalDateTimeInputValue(initial ?? picks.find((pick) => pick.id === "next_4am")?.at ?? now),
  );
  const timeFormat = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {picks.map((pick) => (
          <Button
            key={pick.id}
            type="button"
            variant="outline"
            size="multiline"
            className="justify-start"
            disabled={disabled}
            onClick={() => onPick(pick.at)}
          >
            <AlarmClockIcon aria-hidden="true" />
            <span className="flex min-w-0 flex-col items-start">
              <span className="font-medium">{m(QUICK_PICK_LABEL[pick.id])}</span>
              <span className="text-xs text-muted-foreground">{timeFormat.format(pick.at)}</span>
            </span>
          </Button>
        ))}
      </div>
      <form
        id={formId}
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const at = fromLocalDateTimeInputValue(customValue);
          if (at) onPick(at);
        }}
      >
        <Label htmlFor={`${formId}-at`}>
          <T>Pick a time</T>
        </Label>
        <Input
          type="datetime-local"
          id={`${formId}-at`}
          nativeInput
          className="w-56"
          value={customValue}
          disabled={disabled}
          onChange={(event) => {
            setCustomValue(event.target.value);
            onCustomValidChange?.(fromLocalDateTimeInputValue(event.target.value) !== null);
          }}
        />
      </form>
    </div>
  );
}
