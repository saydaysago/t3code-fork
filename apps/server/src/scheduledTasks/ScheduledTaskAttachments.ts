import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  createDeterministicAttachmentId,
  parseAttachmentFileExtension,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../provider/DocumentText.ts";

/**
 * Fork: files a "Send at…" task sends. Saves claim uploads into task copies (uploads expire
 * in a day); each run copies them again for its message. Own table, not a migration number.
 * Optional service, so upstream tests that build ScheduledTaskService without it still pass.
 */

export class ScheduledTaskAttachmentError extends Schema.TaggedError<ScheduledTaskAttachmentError>()(
  "ScheduledTaskAttachmentError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface ClaimedTaskAttachments {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  /** Removes the files this claim made, for a save that failed. */
  readonly release: Effect.Effect<void>;
}

export class ScheduledTaskAttachmentStore extends Context.Service<
  ScheduledTaskAttachmentStore,
  {
    /** Every task's attachments, by task id. Tasks without attachments are absent. */
    readonly readAll: () => Effect.Effect<
      ReadonlyMap<string, ReadonlyArray<ChatAttachment>>,
      ScheduledTaskAttachmentError
    >;
    readonly read: (
      taskId: ScheduledTaskId,
    ) => Effect.Effect<ReadonlyArray<ChatAttachment>, ScheduledTaskAttachmentError>;
    /**
     * The list a save stores. Pending uploads are copied into task-owned files; other ids
     * must already belong to the task, so a save cannot adopt another thread's files.
     */
    readonly claim: (input: {
      readonly attachments: ReadonlyArray<ChatAttachment>;
      readonly stored: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<ClaimedTaskAttachments, ScheduledTaskAttachmentError>;
    /** Stores the saved list, then removes the files of `previous` that it no longer lists. */
    readonly commit: (input: {
      readonly taskId: ScheduledTaskId;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      readonly previous: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<void, ScheduledTaskAttachmentError>;
    /** Drops the attachments of tasks that no longer exist, files included. */
    readonly prune: () => Effect.Effect<void>;
    /**
     * Copies a task's files for one message. Ids derive from the message, so a replayed run
     * reuses the copies its first attempt made.
     */
    readonly copyForMessage: (input: {
      /** The thread the message goes to, when known; it names the copies. */
      readonly owner: string;
      readonly messageId: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<ReadonlyArray<ChatAttachment>, ScheduledTaskAttachmentError>;
  }
>()("t3/scheduledTasks/ScheduledTaskAttachments/ScheduledTaskAttachmentStore") {}

/** Attachment id segment for a task's stored copies. */
const TASK_ATTACHMENT_SEGMENT = "scheduled";

const AttachmentsJson = Schema.fromJsonString(Schema.Array(ChatAttachment));
const decodeAttachmentsJson = Schema.decodeUnknownEffect(AttachmentsJson);
const encodeAttachmentsJson = Schema.encodeEffect(AttachmentsJson);
const isAttachmentClaimError = Schema.is(AttachmentClaims.AttachmentClaimError);

const storeError = (message: string) => (cause: unknown) =>
  new ScheduledTaskAttachmentError({
    message: isAttachmentClaimError(cause) ? cause.message : message,
    cause,
  });

interface AttachmentRow {
  readonly task_id: string;
  readonly attachments_json: string;
}

export const layer = Layer.effect(
  ScheduledTaskAttachmentStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const documents = yield* DocumentText.DocumentText;

    const decodeRows = Effect.fnUntraced(function* (rows: ReadonlyArray<AttachmentRow>) {
      const byTask = new Map<string, ReadonlyArray<ChatAttachment>>();
      for (const row of rows) {
        const decoded = yield* Effect.result(decodeAttachmentsJson(row.attachments_json));
        if (decoded._tag === "Success") byTask.set(row.task_id, decoded.success);
        else
          yield* Effect.logWarning("Skipping undecodable scheduled task attachments", {
            taskId: row.task_id,
          });
      }
      return byTask;
    });

    const removeFiles = (attachments: ReadonlyArray<ChatAttachment>) =>
      AttachmentClaims.releaseClaimedAttachments(
        attachments.flatMap((attachment) => {
          const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
          return path === null ? [] : [path, `${path}.txt`];
        }),
      ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));

    const prune = Effect.fn("ScheduledTaskAttachments.prune")(function* () {
      const orphans = yield* decodeRows(
        yield* sql<AttachmentRow>`
          SELECT task_id, attachments_json FROM fork_scheduled_task_attachments
          WHERE task_id NOT IN (SELECT task_id FROM scheduled_tasks)
        `,
      );
      for (const [taskId, attachments] of orphans) {
        yield* removeFiles(attachments);
        yield* sql`DELETE FROM fork_scheduled_task_attachments WHERE task_id = ${taskId}`;
      }
    });
    const pruneQuietly = () =>
      prune().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not remove scheduled task attachments", { cause }),
        ),
      );

    yield* sql`
      CREATE TABLE IF NOT EXISTS fork_scheduled_task_attachments (
        task_id TEXT PRIMARY KEY,
        attachments_json TEXT NOT NULL
      )
    `;
    yield* pruneQuietly();

    const copyOne = Effect.fnUntraced(function* (
      input: { readonly owner: string; readonly messageId: string },
      attachment: ChatAttachment,
      index: number,
    ) {
      const source = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      const baseId = createDeterministicAttachmentId(
        input.owner,
        `${input.messageId}:${index}:${attachment.id}`,
      );
      const extension = parseAttachmentFileExtension(attachment.id);
      const copy: ChatAttachment | null =
        baseId === null
          ? null
          : {
              ...attachment,
              id: ChatAttachmentId.make(extension === null ? baseId : `${baseId}-${extension}`),
            };
      const target =
        copy === null
          ? null
          : resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment: copy });
      if (source === null || copy === null || target === null) {
        return yield* new ScheduledTaskAttachmentError({
          message: `Attachment '${attachment.name}' cannot be sent: invalid attachment id.`,
        });
      }
      const exists = (path: string) =>
        fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
      if (!(yield* exists(target))) {
        if (!(yield* exists(source))) {
          return yield* new ScheduledTaskAttachmentError({
            message: `Attachment '${attachment.name}' cannot be sent: the scheduled copy is missing.`,
          });
        }
        yield* fileSystem
          .copyFile(source, target)
          .pipe(
            Effect.mapError(
              storeError(
                `Failed to copy attachment '${attachment.name}' for the scheduled message.`,
              ),
            ),
            Effect.uninterruptible,
          );
      }
      if ((yield* exists(`${source}.txt`)) && !(yield* exists(`${target}.txt`))) {
        yield* fileSystem.copyFile(`${source}.txt`, `${target}.txt`).pipe(Effect.ignore);
      }
      return copy;
    });

    return ScheduledTaskAttachmentStore.of({
      readAll: Effect.fn("ScheduledTaskAttachmentStore.readAll")(
        function* () {
          return yield* decodeRows(
            yield* sql<AttachmentRow>`SELECT task_id, attachments_json FROM fork_scheduled_task_attachments`,
          );
        },
        Effect.mapError(storeError("Could not load scheduled task attachments.")),
      ),
      read: Effect.fn("ScheduledTaskAttachmentStore.read")(
        function* (taskId: ScheduledTaskId) {
          const byTask = yield* decodeRows(
            yield* sql<AttachmentRow>`
              SELECT task_id, attachments_json FROM fork_scheduled_task_attachments
              WHERE task_id = ${taskId}
            `,
          );
          return byTask.get(taskId) ?? [];
        },
        Effect.mapError(storeError("Could not load scheduled task attachments.")),
      ),
      claim: Effect.fn("ScheduledTaskAttachmentStore.claim")(function* (input: {
        readonly attachments: ReadonlyArray<ChatAttachment>;
        readonly stored: ReadonlyArray<ChatAttachment>;
      }) {
        const storedIds = new Set(input.stored.map((attachment) => attachment.id));
        const foreign = input.attachments.find(
          (attachment) =>
            !AttachmentClaims.attachmentIsPendingUpload(attachment) &&
            !storedIds.has(attachment.id),
        );
        if (foreign !== undefined) {
          return yield* new ScheduledTaskAttachmentError({
            message: `Attachment '${foreign.name}' cannot be scheduled. Attach it again.`,
          });
        }
        const claimed = yield* AttachmentClaims.claimPendingAttachments({
          threadId: TASK_ATTACHMENT_SEGMENT,
          attachments: input.attachments,
        }).pipe(
          Effect.provideService(ServerConfig.ServerConfig, config),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(DocumentText.DocumentText, documents),
          Effect.mapError(storeError("Could not store the attachments.")),
        );
        return {
          attachments: claimed.attachments,
          release: AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          ),
        } satisfies ClaimedTaskAttachments;
      }),
      commit: Effect.fn("ScheduledTaskAttachmentStore.commit")(
        function* (input: {
          readonly taskId: ScheduledTaskId;
          readonly attachments: ReadonlyArray<ChatAttachment>;
          readonly previous: ReadonlyArray<ChatAttachment>;
        }) {
          if (input.attachments.length === 0) {
            yield* sql`DELETE FROM fork_scheduled_task_attachments WHERE task_id = ${input.taskId}`;
          } else {
            const json = yield* encodeAttachmentsJson(input.attachments);
            yield* sql`
              INSERT INTO fork_scheduled_task_attachments (task_id, attachments_json)
              VALUES (${input.taskId}, ${json})
              ON CONFLICT (task_id) DO UPDATE SET attachments_json = excluded.attachments_json
            `;
          }
          const kept = new Set(input.attachments.map((attachment) => attachment.id));
          yield* removeFiles(input.previous.filter((attachment) => !kept.has(attachment.id)));
        },
        Effect.mapError(storeError("Could not store the attachments.")),
      ),
      prune: pruneQuietly,
      copyForMessage: Effect.fn("ScheduledTaskAttachmentStore.copyForMessage")(function* (input: {
        readonly owner: string;
        readonly messageId: string;
        readonly attachments: ReadonlyArray<ChatAttachment>;
      }) {
        return yield* Effect.forEach(
          input.attachments,
          (attachment, index) => copyOne(input, attachment, index),
          { concurrency: 1 },
        );
      }),
    });
  }),
);
