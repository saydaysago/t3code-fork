// oxlint-disable effecttsgo/node-builtin-import -- The test seeds and inspects real attachment files on disk.
import * as NodeFS from "node:fs";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ScheduledTaskAttachments from "./ScheduledTaskAttachments.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const projectId = ProjectId.make("project:test");
const threadId = ThreadId.make("thread:attachments");
const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);

const layerPlatform = Layer.mergeAll(NodeServices.layer).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-scheduled-attachments-" }),
  ),
  Layer.provideMerge(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
);

const layerStorage = SqlitePersistence.layerMemory.pipe(Layer.provideMerge(layerPlatform));

const serviceLayer = (sent: Ref.Ref<ReadonlyArray<ChatAttachment> | null>) =>
  ScheduledTaskService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          sendToThread: (input) => Ref.set(sent, input.attachments).pipe(Effect.as({} as never)),
          getThreadShell: () =>
            Effect.succeed({ projectId, archivedAt: null, deletedAt: null } as never),
          getProjectThreadRecords: () => Effect.succeed({ runs: [] } as never),
          waitForThread: () => Effect.never,
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        NodeCrypto.layer,
        Scheduler.layer,
      ),
    ),
    Layer.provide(ScheduledTaskAttachments.layer),
  );

const stagePendingImage = Effect.fn("test.stagePendingImage")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const attachment: ChatAttachment = {
    type: "image",
    id: ChatAttachmentId.make(createPendingAttachmentId("png")),
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: bytes.byteLength,
  };
  const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment })!;
  NodeFS.mkdirSync(config.attachmentsDir, { recursive: true });
  NodeFS.writeFileSync(path, bytes);
  return attachment;
});

const pathOf = Effect.fn("test.pathOf")(function* (attachment: ChatAttachment) {
  const config = yield* ServerConfig.ServerConfig;
  return resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment })!;
});

const taskInput = (attachments: ReadonlyArray<ChatAttachment>): ScheduledTaskUpsertInput => ({
  id: ScheduledTaskId.make("task:send-at"),
  title: "Look at this",
  prompt: "What is wrong in this screenshot?",
  enabled: true,
  schedule: { type: "interval", everyMs: 60 * 60_000 },
  projectId,
  threadId,
  threadMode: "continue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  attachments,
});

it.effect("a scheduled send keeps its upload and sends its own copy each run", () =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<ChatAttachment> | null>(null);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const pending = yield* stagePendingImage();
      const { task } = yield* service.upsert(taskInput([pending]));

      const stored = task.attachments?.[0];
      assert.isDefined(stored);
      assert.match(stored!.id, /^scheduled-/);
      const storedPath = yield* pathOf(stored!);
      assert.deepEqual(new Uint8Array(NodeFS.readFileSync(storedPath)), bytes);
      assert.deepEqual((yield* service.list()).tasks[0]?.attachments, task.attachments);

      // An edit that leaves the files out keeps them.
      const { attachments: _omit, ...withoutAttachments } = taskInput([]);
      const edited = yield* service.upsert({ ...withoutAttachments, title: "Renamed" });
      assert.deepEqual(edited.task.attachments, task.attachments);

      yield* service.runNow({ id: task.id });
      const copies = (yield* Ref.get(sent)) ?? [];
      assert.lengthOf(copies, 1);
      assert.match(copies[0]!.id, /^thread-attachments-/);
      assert.notEqual(copies[0]!.id, stored!.id);
      const copyPath = yield* pathOf(copies[0]!);
      assert.deepEqual(new Uint8Array(NodeFS.readFileSync(copyPath)), bytes);

      // Deleting the task removes its copy and leaves the message's.
      yield* service.delete({ id: task.id });
      assert.isFalse(NodeFS.existsSync(storedPath));
      assert.isTrue(NodeFS.existsSync(copyPath));
    }).pipe(Effect.provide(serviceLayer(sent)));
  }).pipe(Effect.provide(layerStorage)),
);

it.effect("a save refuses files that are neither uploads nor the task's own", () =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<ChatAttachment> | null>(null);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const pending = yield* stagePendingImage();
      const foreign: ChatAttachment = {
        ...pending,
        id: ChatAttachmentId.make("thread-other-0f8c2a52-6c43-4d6b-9a1e-3f4b5c6d7e8f-png"),
      };
      const refused = yield* service.upsert(taskInput([foreign])).pipe(Effect.flip);
      assert.include(refused.message, "cannot be scheduled");

      // Removing the files with [] deletes the task's copies.
      const { task } = yield* service.upsert(taskInput([pending]));
      const storedPath = yield* pathOf(task.attachments![0]!);
      const cleared = yield* service.upsert(taskInput([]));
      assert.isUndefined(cleared.task.attachments);
      assert.isFalse(NodeFS.existsSync(storedPath));
    }).pipe(Effect.provide(serviceLayer(sent)));
  }).pipe(Effect.provide(layerStorage)),
);
