import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { I18nProvider } from "../i18n/I18nProvider";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../state/entities";
import {
  useScheduledSends,
  useScheduledSendTimes,
  type ScheduledSendEntry,
} from "../state/scheduledSends";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/scheduledSends", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("web");

const project: Project = {
  id: projectId,
  environmentId,
  title: "web",
  workspaceRoot: "/projects/web",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function thread(index: number, settled: boolean): EnvironmentThreadShell {
  const shell = makeThreadFixture({
    environmentId,
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
  return settled ? { ...shell, settledOverride: "settled", settledAt: shell.createdAt } : shell;
}

function send(id: string, threadId: ThreadId | null, nextRunAt: string): ScheduledSendEntry {
  return {
    environmentId,
    task: {
      id,
      title: `Scheduled ${id}`,
      prompt: `Prompt ${id}`,
      threadId,
      projectId,
      nextRunAt,
      attachments: [],
    } as unknown as ScheduledSendEntry["task"],
  };
}

const rowKey = (shell: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));

describe("sidebar scheduled sends", () => {
  it("lists scheduled work in its project folder after active threads and tints its rows", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: true,
      sidebarWorkingShelfEnabled: false,
    });

    const active = thread(0, false);
    const parkedScheduled = thread(1, true);
    const settled = thread(2, true);
    const threadSend = send("for-thread", parkedScheduled.id, "2026-01-01T09:00:00.000Z");
    const newThreadSend = send("new-thread", null, "2026-01-01T10:00:00.000Z");

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([project]);
    vi.mocked(useQuietThreadShells).mockReturnValue([active, parkedScheduled, settled]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          environmentId,
          {
            environment: { capabilities: { oneTimeSchedules: true } },
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(useScheduledSends).mockReturnValue([threadSend, newThreadSend]);
    vi.mocked(useScheduledSendTimes).mockReturnValue(
      new Map([[rowKey(parkedScheduled), threadSend.task.nextRunAt]]),
    );
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      for (const mock of [
        useNowMinute,
        useProjects,
        useQuietThreadShells,
        useServerConfigs,
        useScheduledSends,
        useScheduledSendTimes,
        useHandleNewThread,
      ]) {
        vi.mocked(mock).mockReset();
      }
    });

    await using screen = await render(
      <I18nProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </I18nProvider>,
    );

    const sendRow = screen.getByTestId("sidebar-scheduled-send-row");
    await expect.element(sendRow).toBeInTheDocument();
    await expect.element(sendRow).toHaveAccessibleName(/Scheduled new-thread/);

    const order = [...screen.container.querySelectorAll("[data-sidebar-row]")].map((row) =>
      row.getAttribute("data-sidebar-row"),
    );
    const activeAt = order.indexOf(rowKey(active));
    const scheduledThreadAt = order.indexOf(rowKey(parkedScheduled));
    const sendAt = order.indexOf("scheduled-send:new-thread");
    const settledAt = order.indexOf(rowKey(settled));
    expect(activeAt, order.join(", ")).toBeGreaterThanOrEqual(0);
    expect(scheduledThreadAt, order.join(", ")).toBeGreaterThan(activeAt);
    expect(sendAt, order.join(", ")).toBeGreaterThan(scheduledThreadAt);
    // The done thread without a send stays on the settled shelf, below the folder.
    expect(settledAt === -1 || settledAt > sendAt, order.join(", ")).toBe(true);

    const scheduledRow = screen.container.querySelector(
      `[data-sidebar-row="${rowKey(parkedScheduled)}"]`,
    )!;
    expect(scheduledRow.className).toContain("bg-info/6");
    expect(scheduledRow.querySelector('[role="img"]')?.getAttribute("aria-label")).toBeTruthy();
    const activeRow = screen.container.querySelector(`[data-sidebar-row="${rowKey(active)}"]`)!;
    expect(activeRow.className).not.toContain("bg-info/6");
  });
});
