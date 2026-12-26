import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQuietThreadStructure } from "../../state/use-thread-detail";

/** Sends an unread Claude steer at once, as Claude Code's Ctrl+Enter does. */
export function SteerSendNowButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly item: OrchestrationV2TurnItem | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const structure = useQuietThreadStructure(scopeThreadRef(props.environmentId, props.threadId));
  const sendSteerNow = useAtomCommand(threadEnvironment.sendSteerNow, "send steer now");
  const [busy, setBusy] = useState(false);
  const item = props.item;
  if (item?.type !== "user_message" || item.status !== "pending" || item.sentNow === true) {
    return null;
  }
  const driver = structure?.projection.providerThreads.find(
    (candidate) => candidate.id === item.providerThreadId,
  )?.driver;
  if (driver !== "claudeAgent") return null;
  const onPress = async () => {
    setBusy(true);
    const result = await sendSteerNow({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, messageId: item.messageId },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        m(msg("Could not send steer now")),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
      );
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Send this steer now`}
      disabled={busy}
      onPress={() => void onPress()}
      className="active:opacity-70 disabled:opacity-40"
    >
      <View className="flex-row items-center gap-1 rounded-full bg-primary px-2.5 py-1">
        <SymbolView name="arrow.up" size={11} tintColorClassName="accent-primary-foreground" />
        <Text className="font-t3-medium text-xs text-primary-foreground">
          <T>Send now</T>
        </Text>
      </View>
    </Pressable>
  );
}
