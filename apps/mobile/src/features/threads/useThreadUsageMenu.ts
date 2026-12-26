import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  collectProviderUsageLimits,
  remainingPercent,
  threadHttpQuotas,
  withFreshestUsageLimits,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { msg, useMessages } from "gt-react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useNowMinuteMs } from "../../lib/clock";
import { environmentPresentations } from "../../state/presentation";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { openSettings } from "../settings/settings-navigation";

export interface ThreadUsageMenuInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly serverConfig: ServerConfig | null;
  readonly modelSelection: ModelSelection;
}

function formatTokens(value: number): string {
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 1_000_000) return `${Math.round(value / 1_000)}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** The header's usage menu: the thread's context, then its provider's limit windows. */
export function useThreadUsageMenu(input: ThreadUsageMenuInput | null): AppBarMenu | null {
  const m = useMessages();
  const navigation = useNavigation();
  const now = useNowMinuteMs();
  const structure = useQuietThreadStructure(
    input === null ? null : scopeThreadRef(input.environmentId, input.threadId),
  );
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  if (input === null) return null;
  const openUsage = () => openSettings(navigation, "SettingsUsage");
  const items: AppBarMenuItem[] = [];

  const projection = structure?.projection;
  if (projection !== undefined) {
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === projection.thread.activeProviderThreadId,
    );
    const context = deriveLatestContextWindowSnapshot(
      projection.visibleTurnItems,
      latestProviderTurnTokenUsage(projection.providerTurns, projection, providerThread),
      providerThread,
    );
    if (context !== null) {
      items.push({
        id: "context",
        icon: "text.alignleft",
        title:
          context.usedPercentage !== null
            ? m(msg`Context: ${{ percent: Math.round(context.usedPercentage) }}% used`)
            : m(msg`Context: ${{ tokens: formatTokens(context.usedTokens ?? 0) }} tokens`),
        ...(context.maxTokens != null
          ? {
              subtitle: m(
                msg`${{ used: formatTokens(context.usedTokens ?? 0) }} of ${{ max: formatTokens(context.maxTokens) }} tokens`,
              ),
            }
          : {}),
        onPress: openUsage,
      });
    }
  }

  const windowItem = (
    key: string,
    window: Pick<ServerProviderUsageWindow, "label" | "usedPercent" | "resetsAt">,
    prefix?: string,
  ): AppBarMenuItem => {
    const resetsAt = window.resetsAt === undefined ? null : Date.parse(window.resetsAt);
    const label = prefix === undefined ? window.label : `${prefix} ${window.label}`;
    return {
      id: key,
      icon: "gauge.with.dots.needle.33percent",
      title: m(
        msg`${{ label }}: ${{ percent: remainingPercent(window as ServerProviderUsageWindow) }}% left`,
      ),
      ...(resetsAt !== null && resetsAt > now
        ? {
            subtitle: m(msg`Resets in ${{ duration: formatDuration(resetsAt - now, m) }}`),
          }
        : {}),
      onPress: openUsage,
    };
  };

  // Same as the usage page: another connected machine may hold a newer reading of this login.
  const providers = withFreshestUsageLimits(
    input.serverConfig?.providers ?? [],
    [...presentations].flatMap(([id, presentation]) =>
      id === input.environmentId ? [] : (presentation.serverConfig?.providers ?? []),
    ),
  );
  const sources = input.serverConfig?.usageLimitSources ?? [];
  const { instanceId, model } = input.modelSelection;
  const report = collectProviderUsageLimits(instanceId, providers, sources, now, model);
  const account =
    report?.accounts.find((entry) => entry.instanceId === instanceId) ?? report?.accounts[0];
  if (account !== undefined && limitsNotice(account.limits) === null) {
    for (const window of account.limits.windows) {
      items.push(windowItem(`limit-${window.id}`, window));
    }
  }
  for (const quota of threadHttpQuotas(instanceId, model, sources)) {
    items.push(windowItem(`quota-${quota.key}`, quota.window, quota.accountLabel));
  }

  if (items.length === 0) {
    items.push({
      id: "none",
      title: m(msg("No usage reported yet")),
      disabled: true,
      onPress: () => {},
    });
  }
  return {
    title: m(msg({ context: "thread header menu, context and limits" })`Usage`),
    icon: "gauge.with.dots.needle.33percent",
    separateBackground: false,
    items: [
      { id: "usage-rows", inline: true, items },
      {
        id: "open-usage",
        title: m(msg("Open usage")),
        icon: "chart.bar.xaxis",
        onPress: openUsage,
      },
    ],
  };
}
