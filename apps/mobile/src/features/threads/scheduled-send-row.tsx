import { T, useGT, useLocale } from "gt-react-native";
import { memo } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { RowPressable } from "../../components/ui/RowPressable";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import type { ScheduledSend } from "../../state/scheduled-sends";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  THREAD_LIST_V2_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_DIVIDERS,
  getThreadListV2RowAppearance,
  selectedThreadRowColors,
} from "./thread-list-v2-row-appearance";

const SCHEDULED_ICON = "calendar.badge.clock" as const;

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

/** Fork: the clock and send time a thread row shows while a scheduled message waits for it. */
export function ScheduledSendBadge(props: { readonly at: string; readonly selected: boolean }) {
  const locale = useLocale();
  const nowMs = useNowMinuteMs();
  const label = formatScheduledSendTime(new Date(props.at), new Date(nowMs), locale);
  return (
    <View className="flex-row items-center gap-1">
      <SymbolView
        name={SCHEDULED_ICON}
        size={12}
        tintColorClassName={
          props.selected ? selectedThreadRowColors.iconTintClassName : "accent-primary-text"
        }
        type="monochrome"
      />
      <Text
        className={cn(
          "text-xs font-t3-bold",
          props.selected ? selectedThreadRowColors.foregroundClassName : "text-primary-text",
        )}
      >
        {label}
      </Text>
    </View>
  );
}

/** Send now, copy, or delete a scheduled message; returns when the choice is made. */
export function useScheduledSendActions() {
  const gt = useGT();
  const locale = useLocale();
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled send now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled send delete",
  });
  return (send: ScheduledSend) => {
    const time = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(send.at));
    const files =
      send.attachmentCount > 0 ? gt` With ${{ count: send.attachmentCount }} file(s).` : "";
    Dialog.alert(gt`Scheduled message`, `${gt`Sends ${{ time }}.`}${files}\n\n${send.prompt}`, [
      { text: gt`Close`, style: "cancel" },
      {
        text: gt`Delete`,
        style: "destructive",
        onPress: () => {
          void remove({ environmentId: send.environmentId, input: { id: send.id } });
        },
      },
      { text: gt`Copy text`, onPress: () => void copyTextWithHaptic(send.prompt) },
      {
        text: gt`Send now`,
        onPress: () => {
          void (async () => {
            const sent = await runNow({
              environmentId: send.environmentId,
              input: { id: send.id },
            });
            // A run before the chosen time does not use up a one-time task, so remove it.
            if (sent._tag === "Success") {
              await remove({ environmentId: send.environmentId, input: { id: send.id } });
            }
          })();
        },
      },
    ]);
  };
}

/** Fork: a scheduled message that will start a new thread, listed beside the unsent drafts. */
export const ThreadListV2ScheduledSendRow = memo(function ThreadListV2ScheduledSendRow(props: {
  readonly send: ScheduledSend;
  readonly pane?: "screen" | "sidebar";
  /** Listed inside its project folder: one line, indented like the folder's threads. */
  readonly inFolder?: boolean;
  readonly showTrailingDivider?: boolean;
}) {
  const { send } = props;
  const gt = useGT();
  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const rowAppearance = getThreadListV2RowAppearance(theme, sidebarPane, false);
  const openActions = useScheduledSendActions();
  const folderContent = (
    <View className="flex-row items-center gap-2">
      <Text className={cn("flex-1 text-sm", rowAppearance.foregroundClassName)} numberOfLines={1}>
        {send.title}
      </Text>
      {send.attachmentCount > 0 ? (
        <SymbolView
          name="doc"
          size={11}
          tintColorClassName={rowAppearance.tertiaryIconTintClassName}
          type="monochrome"
        />
      ) : null}
      <ScheduledSendBadge at={send.at} selected={false} />
    </View>
  );
  const content = (
    <View className="gap-1">
      <View className="flex-row items-center gap-2">
        <Text
          className={cn("flex-1 text-base font-t3-medium", rowAppearance.foregroundClassName)}
          numberOfLines={2}
        >
          {send.title}
        </Text>
        <ScheduledSendBadge at={send.at} selected={false} />
      </View>
      <View className="flex-row items-center gap-1">
        <Text className={cn("text-xs", rowAppearance.tertiaryForegroundClassName)}>
          <T>Starts a new thread</T>
        </Text>
        {send.attachmentCount > 0 ? (
          <View className="flex-row items-center gap-0.5">
            <SymbolView
              name="doc"
              size={11}
              tintColorClassName={rowAppearance.tertiaryIconTintClassName}
              type="monochrome"
            />
            <Text className={cn("text-xs", rowAppearance.tertiaryForegroundClassName)}>
              {send.attachmentCount}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
  return (
    <RowPressable
      accessibilityLabel={gt`Scheduled message: ${{ title: send.title }}`}
      accessibilityHint={gt`Opens options to send it now, copy it, or delete it.`}
      accessibilityRole="button"
      className={cn(rowAppearance.className, "bg-primary/5")}
      interactionClassName={rowAppearance.interactionClassName}
      interactionOpacity={rowAppearance.interactionOpacity}
      onPress={() => openActions(send)}
      style={rowAppearance.cardStyle}
    >
      {props.inFolder ? (
        <View
          className={cn(
            "min-h-[38px] justify-center py-1.5",
            sidebarPane
              ? THREAD_LIST_V2_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME
              : THREAD_LIST_V2_FOLDER_ROW_CONTENT_CLASS_NAME,
          )}
        >
          {folderContent}
        </View>
      ) : sidebarPane ? (
        content
      ) : (
        <View>
          <View className={THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME}>{content}</View>
          {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
            <View className="ml-5 h-px bg-border-subtle" />
          ) : null}
        </View>
      )}
    </RowPressable>
  );
});
