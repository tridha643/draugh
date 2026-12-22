import { Schema } from "effect";
import { callerIdentity } from "../auth/grant.ts";
import { RegisterWebhookRequest } from "../../domain/api.ts";
import { UploadAssetRequest, uploadFromEnvelope } from "../../domain/assets.ts";
import { MAX_WEBHOOKS_PER_BOARD } from "../../domain/limits.ts";
import { ReadTraceQuery, SyncTraceRequest } from "../../domain/trace.ts";
import {
  defineTool,
  LOCAL_UPDATE,
  READ_ONLY,
  defineBoardTool,
  LOCAL_CREATE,
  OPEN_WORLD,
  DESTRUCTIVE,
} from "./tool-definition.ts";
import { requireFound, jsonResult, ToolError } from "./tool-output.ts";
import { NoArgs, OptionalBoardId } from "./tool-schemas.ts";

export const uploadAssetTool = defineTool({
  name: "upload_asset",
  title: "Upload asset",
  description:
    "Upload a workspace asset as base64 with contentType or filename. Reference the returned URL from cards. Raster images and videos display inline. SVG and document files download separately. Identical bytes reuse the asset ID.",
  hints: LOCAL_UPDATE,
  scope: "write",
  input: Schema.Struct({
    dataBase64: UploadAssetRequest.fields.dataBase64.annotate({
      description: "The file's bytes as standard base64 (whitespace ignored).",
    }),
    contentType: UploadAssetRequest.fields.contentType.annotate({
      description: "MIME type such as image/png; omit to infer it from filename.",
    }),
    filename: UploadAssetRequest.fields.filename.annotate({
      description: "Original file name; its extension sets the type when contentType is omitted.",
    }),
  }),
  recover: {
    payload_too_large:
      "Assets are capped at 16 MiB here (64 MiB videos over POST /v1/assets), and referenced assets can fill the workspace budget. Upload a smaller file.",
  },
  run: async (a, _h, caller, workspace) => {
    const upload = requireFound(
      uploadFromEnvelope(a),
      "dataBase64 is not valid base64. Encode the file's bytes as standard base64 with padding.",
    );
    return jsonResult(await workspace.uploadAsset(upload, caller));
  },
});

export const getIdentityTool = defineTool({
  name: "get_identity",
  title: "Get identity",
  description: "Check this connection’s authenticated Draugh instance, caller kind and granted scopes before acting.",
  hints: READ_ONLY,
  scope: "read",
  input: NoArgs,
  run: async (_args, _h, caller) => jsonResult(callerIdentity(caller)),
});

export const readTraceTool = defineBoardTool({
  name: "read_trace",
  title: "Read trace",
  description:
    "Read this board's most recent Timeline steps in chronological order. The count includes all retained steps.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    limit: ReadTraceQuery.fields.limit.annotate({ description: "Newest steps to return, 1-2000.", default: 200 }),
  }),
  run: async (a, h, caller) => jsonResult(await h.readTrace(a, caller)),
});

export const syncTraceTool = defineBoardTool({
  name: "sync_trace",
  title: "Sync trace",
  description:
    "Append steps to this board's Timeline. Provide a stable source to replace earlier steps from that source on each sync. Only the newest 2,000 steps are retained.",
  hints: LOCAL_CREATE,
  scope: "write-or-edit",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    steps: SyncTraceRequest.fields.steps.annotate({
      description:
        "Up to 2000 steps {kind, title, detail?, timestamp?, status?, tool?, durationMs?, cardId?}; cardId links the step to a card.",
    }),
    source: SyncTraceRequest.fields.source.annotate({
      description: "Transcript or session id the steps come from; a re-sync replaces that source's steps.",
    }),
  }),
  run: async (a, h, caller) => jsonResult(await h.syncTrace(a, caller)),
});

export const registerWebhookTool = defineBoardTool({
  name: "register_webhook",
  title: "Register webhook",
  description: `Register an HMAC-SHA256 signed webhook for this board's events. Requires webhooks scope and a tailnet or explicitly allowed destination. Use review.submitted for human handoffs. Each board supports up to ${MAX_WEBHOOKS_PER_BOARD} webhooks. Returns the webhook and its signing secret, shown only here.`,
  hints: { ...OPEN_WORLD, idempotentHint: false },
  scope: "webhooks",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    url: RegisterWebhookRequest.fields.url.annotate({ description: "Destination URL Draugh POSTs events to." }),
    events: RegisterWebhookRequest.fields.events.annotate({
      description: "Events to deliver; review.submitted is the recommended one.",
    }),
    format: RegisterWebhookRequest.fields.format.annotate({
      description: "'draugh' posts the raw event; 'grok-routine' posts a routine payload.",
      default: "draugh",
    }),
    bearerToken: RegisterWebhookRequest.fields.bearerToken.annotate({
      description: "Sent as Authorization: Bearer <token>; never echoed back.",
    }),
  }),
  run: async (a, h, caller) => jsonResult(await h.registerWebhook(a, caller)),
});

export const deleteWebhookTool = defineBoardTool({
  name: "delete_webhook",
  title: "Delete webhook",
  description: "Remove a webhook you registered on this board. Returns { deleted: true }.",
  hints: DESTRUCTIVE,
  scope: "webhooks",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: Schema.String.annotate({ description: "Webhook id from register_webhook." }),
  }),
  run: async ({ id }, h, caller) => {
    const out = await h.deleteWebhook(id, caller);
    if (!out.deleted) throw new ToolError(`Webhook ${id} not found. Pass an id that register_webhook returned to you.`);
    return jsonResult(out);
  },
});
