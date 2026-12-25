import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { Schema } from "effect";
import { writeAtomicFile } from "../adapters/fs/atomic.ts";
import { PutCardRequest } from "../domain/api.ts";
import { referencedAssetNames } from "../domain/assets.ts";
import { baseVersionOf, CardId } from "../domain/board-ids.ts";
import { bundleDesign, type DesignBundle } from "../domain/design-bundle.ts";
import { decideDesignWrite, type DesignVersion, type FolderWatch, isSyncDue } from "../domain/design-sync.ts";
import type { CliCard } from "../ports/client.ts";
import { withBoard } from "./board-target.ts";
import { optionalField, usageError } from "./cli-args.ts";
import { type BoardCtx, type CliCommands, remoteBase } from "./cli-context.ts";
import { describeError } from "./describe-error.ts";
import { readDesignFile, scanDesignFolder } from "./design-folder.ts";
import { markLine } from "./mark-commands.ts";

const RETRY_POLLS = 20;

const digestOf = (...parts: ReadonlyArray<string>): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);

const designCardId = (root: string, page: string): CardId => {
  const slug = page
    .toLowerCase()
    .replace(/\.html?$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40);
  return Schema.decodeSync(CardId)(`design-${slug}-${digestOf(root, page)}`);
};

const PublishedDesigns = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Array(Schema.NullOr(Schema.String))),
);

const openPublished = (path: string) => {
  const versions = new Map<string, ReadonlyArray<DesignVersion>>(
    existsSync(path) ? Object.entries(Schema.decodeUnknownSync(PublishedDesigns)(readFileSync(path, "utf8"))) : [],
  );
  const save = async (page: string, next: ReadonlyArray<DesignVersion>): Promise<void> => {
    versions.set(page, next);
    await mkdir(dirname(path), { recursive: true });
    await writeAtomicFile(path, JSON.stringify(Object.fromEntries(versions)));
  };
  return { pages: () => [...versions.keys()], versionsOf: (page: string) => versions.get(page) ?? [null], save };
};

const createFolderSync = (ctx: BoardCtx, root: string) => {
  const { client, io } = ctx;
  const target = digestOf(remoteBase(ctx) ?? ctx.env.boardDir, ctx.boardId, root);
  const published = openPublished(join(io.home, ".local", "state", "draugh", "design-sync", `${target}.json`));
  const told = new Map<string, string>();

  const tell = (print: (line: string) => void, subject: string, message: string): void => {
    if (told.get(subject) === message) return;
    told.set(subject, message);
    print(`${subject}: ${message}`);
  };

  const writeDesign = async (id: CardId, design: DesignBundle, card: typeof CliCard.Type | null): Promise<void> => {
    const held = referencedAssetNames(card === null ? [] : [card.content]);
    for (const [name, upload] of design.uploads) if (!held.has(name)) await client.uploadAsset(upload);
    const req = Schema.decodeUnknownSync(PutCardRequest)({
      kind: "html",
      content: design.content,
      baseVersion: card?.baseVersion ?? null,
      idempotencyKey: randomUUID(),
      ...optionalField("title", card === null ? design.title : undefined),
    });
    const { userFeedback = [] } = await client.putCard(id, req);
    for (const mark of userFeedback) io.log(markLine(mark));
  };

  // why: the reply to a write can get lost, so each version is saved before it is sent and later recognized as ours.
  const publishPage = async (page: string): Promise<string> => {
    const id = designCardId(root, page);
    const design = bundleDesign(page, (path) => readDesignFile(root, path));
    const wanted = baseVersionOf(design.content);
    const versions = published.versionsOf(page);
    if (isDeepStrictEqual(versions, [wanted])) return id;
    const card = await client.getCard(id, true);
    const current = card === null ? null : baseVersionOf(card.content);
    const decision = decideDesignWrite(versions, current, wanted);
    if (decision === "refuse") {
      throw new Error(`Card ${id} was changed or deleted on the Board. Revert that Card, or rename the file`);
    }
    if (decision === "write") {
      await published.save(page, [...new Set([...versions, wanted])]);
      await writeDesign(id, design, card);
    }
    await published.save(page, [wanted]);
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
    for (const page of published.pages()) {
      if (!pages.includes(page)) tell(io.log, page, `file is gone. Kept Card ${designCardId(root, page)}.`);
    }
    let synced = true;
    for (const page of pages) synced = (await syncPage(page)) && synced;
    return synced;
  };

  return { syncPages, reportFailure: (err: unknown) => tell(io.error, root, describeError(err)) };
};

const followFolder = async (ctx: BoardCtx, root: string): Promise<void> => {
  const { signal } = ctx.io;
  const { syncPages, reportFailure } = createFolderSync(ctx, root);
  let watch: FolderWatch = { seen: null, synced: null, pollsToRetry: Infinity };
  const pollFolder = async (): Promise<void> => {
    const { pages, stamp } = scanDesignFolder(root);
    watch = { ...watch, pollsToRetry: watch.pollsToRetry - 1 };
    if (isSyncDue(watch, stamp)) {
      watch = { ...watch, synced: stamp, pollsToRetry: (await syncPages(pages)) ? Infinity : RETRY_POLLS };
    }
    watch = { ...watch, seen: stamp };
  };
  while (!signal.aborted) {
    await pollFolder().catch(reportFailure);
    await wait(ctx.io.designPollMs, undefined, { signal }).catch(() => undefined);
  }
};

const designSync = async (ctx: BoardCtx): Promise<number> => {
  const folder = ctx.cli.pos[0];
  if (folder === undefined)
    throw usageError("Usage: draugh design-sync <folder> [--once] [--board id] [--url draugh-url]");
  const root = realpathSync(resolve(ctx.io.cwd, folder));
  const { pages } = scanDesignFolder(root);
  if (ctx.cli.booleans.has("once")) return (await createFolderSync(ctx, root).syncPages(pages)) ? 0 : 1;
  await followFolder(ctx, root);
  return 0;
};

export const DESIGN_COMMANDS: CliCommands = [["design-sync", withBoard(designSync)]];
