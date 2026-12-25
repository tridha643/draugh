import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Schema } from "effect";
import { PutCardRequest } from "../domain/api.ts";
import { referencedAssetNames } from "../domain/assets.ts";
import { baseVersionOf, CardId } from "../domain/board-ids.ts";
import { bundleDesign, type DesignBundle } from "../domain/design-bundle.ts";
import {
  decideDesignWrite,
  type FolderWatch,
  isReplayKept,
  isSyncDue,
  ownVersions,
  writeToReplay,
} from "../domain/design-sync.ts";
import { type CliCard, RemoteError } from "../ports/client.ts";
import { withBoard } from "./board-target.ts";
import { optionalField, usageError } from "./cli-args.ts";
import { type BoardCtx, type CliCommands, cliSetting, remoteBase } from "./cli-context.ts";
import { describeError } from "./describe-error.ts";
import { readDesignFile, resolveDesignFolder, scanDesignFolder } from "./design-folder.ts";
import { openDesignRecords, type SavedRecord, type SentWrite } from "./design-records.ts";
import { markLine } from "./mark-commands.ts";

const RETRY_POLLS = 20;

const digestOf = (...parts: ReadonlyArray<string | null>): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);

const designCardId = (root: string, page: string): CardId => {
  const slug = page
    .toLowerCase()
    .replace(/\.html?$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40);
  return Schema.decodeSync(CardId)(`design-${slug}-${digestOf(root, page)}`);
};

const isRejected = (err: unknown): boolean => err instanceof RemoteError && [400, 413].includes(err.status);

const createFolderSync = (ctx: BoardCtx, root: string) => {
  const { client, io } = ctx;
  const target = digestOf(remoteBase(ctx) ?? ctx.env.boardDir, ctx.boardId, root);
  const sender = digestOf(cliSetting(ctx, "token", "DRAUGH_TOKEN"));
  const records = openDesignRecords(join(io.home, ".local", "state", "draugh", "design-sync", `${target}.sqlite`));
  const told = new Map<string, string>();

  const tell = (print: (line: string) => void, subject: string, message: string): void => {
    if (told.get(subject) === message) return;
    told.set(subject, message);
    print(`${subject}: ${message}`);
  };

  const prepareWrite = async (design: DesignBundle, card: typeof CliCard.Type | null): Promise<SentWrite> => {
    const held = referencedAssetNames(card === null ? [] : [card.content]);
    for (const [name, upload] of design.uploads) if (!held.has(name)) await client.uploadAsset(upload);
    const base = card?.baseVersion ?? null;
    const request = Schema.decodeUnknownSync(PutCardRequest)({
      kind: "html",
      content: design.content,
      baseVersion: base,
      idempotencyKey: randomUUID(),
      ...optionalField("title", card === null ? design.title : undefined),
    });
    const createdAfterSeq = card === null ? (await client.snapshot()).seq : null;
    return { base, body: baseVersionOf(design.content), createdAfterSeq, sender, request };
  };

  // why: the reply to a write can get lost, so the write is saved before it is sent and stays saved until its outcome is known.
  const writeDesign = async (id: CardId, page: string, versions: SavedRecord["versions"], sent: SentWrite) => {
    records.save(page, { versions, sent });
    try {
      const { userFeedback = [] } = await client.putCard(id, sent.request);
      for (const mark of userFeedback) io.log(markLine(mark));
    } catch (err) {
      if (isRejected(err)) records.save(page, { versions, sent: null });
      throw err;
    }
    records.save(page, { versions: [sent.body], sent: null });
  };

  // why: replaying a create is only safe while the Board still knows its key. After that it could bring back a deleted Card.
  const checkReplay = async (id: CardId, { createdAfterSeq, sender: sentBy }: SentWrite): Promise<void> => {
    if (createdAfterSeq === null) return;
    const { seq } = await client.snapshot();
    if (sentBy === sender && isReplayKept(createdAfterSeq, seq)) return;
    throw new Error(`Can't tell whether Card ${id} was created and then deleted. Rename the file to make a new Card`);
  };

  const publishPage = async (page: string): Promise<string> => {
    const id = designCardId(root, page);
    const design = bundleDesign(page, (path) => readDesignFile(root, path));
    const wanted = baseVersionOf(design.content);
    const card = await client.getCard(id, true);
    const current = card && {
      base: card.baseVersion,
      body: card.kind === "html" ? baseVersionOf(card.content) : card.kind,
    };
    const record = records.recordOf(page);
    const replay = writeToReplay(record.sent, current, wanted);
    if (replay !== null) {
      await checkReplay(id, replay);
      await writeDesign(id, page, record.versions, replay);
      return publishPage(page);
    }
    const decision = decideDesignWrite(record, current, wanted);
    if (decision === "refuse") {
      throw new Error(`Card ${id} was changed or deleted on the Board. Revert that Card, or rename the file`);
    }
    if (decision === "write") {
      await writeDesign(id, page, ownVersions(record, current), await prepareWrite(design, card));
    } else {
      records.save(page, { versions: [wanted], sent: null });
    }
    return id;
  };

  const syncPage = async (page: string): Promise<boolean> => {
    try {
      tell(io.log, page, `Card ${await publishPage(page)}`);
      return true;
    } catch (err) {
      tell(io.error, page, `not synced. ${describeError(err)}`);
      return false;
    }
  };

  const syncPages = async (pages: ReadonlyArray<string>): Promise<boolean> => {
    for (const page of records.pages()) {
      if (!pages.includes(page)) tell(io.log, page, `file is gone. Kept Card ${designCardId(root, page)}.`);
    }
    let synced = true;
    for (const page of pages) synced = (await syncPage(page)) && synced;
    return synced;
  };

  return {
    syncPages,
    reportFailure: (err: unknown) => tell(io.error, root, describeError(err)),
    [Symbol.dispose]: records[Symbol.dispose],
  };
};

const followFolder = async (ctx: BoardCtx, root: string): Promise<number> => {
  const { signal } = ctx.io;
  using sync = createFolderSync(ctx, root);
  let watch: FolderWatch = { seen: null, synced: null, pollsToRetry: Infinity };
  const pollFolder = async (): Promise<void> => {
    const { pages, stamp } = scanDesignFolder(root);
    watch = { ...watch, pollsToRetry: watch.pollsToRetry - 1 };
    if (isSyncDue(watch, stamp)) {
      watch = { ...watch, synced: stamp, pollsToRetry: (await sync.syncPages(pages)) ? Infinity : RETRY_POLLS };
    }
    watch = { ...watch, seen: stamp };
  };
  while (!signal.aborted) {
    await pollFolder().catch(sync.reportFailure);
    await wait(ctx.io.designPollMs, undefined, { signal }).catch(() => undefined);
  }
  return 0;
};

const designSync = async (ctx: BoardCtx): Promise<number> => {
  const folder = ctx.cli.pos[0];
  if (folder === undefined)
    throw usageError("Usage: draugh design-sync <folder> [--once] [--board id] [--url draugh-url]");
  const root = resolveDesignFolder(resolve(ctx.io.cwd, folder));
  const { pages } = scanDesignFolder(root);
  if (!ctx.cli.booleans.has("once")) return followFolder(ctx, root);
  using sync = createFolderSync(ctx, root);
  return (await sync.syncPages(pages)) ? 0 : 1;
};

export const DESIGN_COMMANDS: CliCommands = [["design-sync", withBoard(designSync)]];
