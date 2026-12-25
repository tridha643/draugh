import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { join, posix } from "node:path";
import { isDesignFile, isDesignPage, isVisiblePath } from "../domain/design-bundle.ts";
import { assetMimeForFilename, MAX_BODY_BYTES, MAX_VIDEO_ASSET_BYTES } from "../domain/limits.ts";

const MAX_DESIGNS = 50;

export const resolveDesignFolder = (path: string): string => {
  if (lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a link. Choose the folder it points to`);
  return realpathSync(path);
};

const identityOf = ({ dev, ino }: Stats): string => `${dev}:${ino}`;

// why: `fd` keeps one file open, so replacing the path after these checks can't change what is read.
export const readOpenDesign = (root: string, path: string, fd: number): Uint8Array => {
  const target = join(root, path);
  const info = fstatSync(fd);
  const isPlain = info.isFile() && info.nlink === 1 && realpathSync(target) === target;
  if (!isPlain || identityOf(info) !== identityOf(lstatSync(target))) {
    throw new Error(`${path} is a link or not a regular file`);
  }
  const limit = assetMimeForFilename(path)?.startsWith("video/") ? MAX_VIDEO_ASSET_BYTES : MAX_BODY_BYTES;
  if (info.size > limit) throw new Error(`${path} is over ${limit} bytes`);
  return readFileSync(fd);
};

export const readDesignFile = (root: string, path: string): Uint8Array => {
  const fd = openSync(join(root, path), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    return readOpenDesign(root, path, fd);
  } finally {
    closeSync(fd);
  }
};

const listDesignFiles = (root: string, dir: string): ReadonlyArray<string> =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = posix.join(dir, entry.name);
    if (!isVisiblePath(entry.name)) return [];
    if (entry.isDirectory()) return listDesignFiles(root, path);
    return entry.isFile() && isDesignFile(path) ? [path] : [];
  });

interface DesignScan {
  readonly pages: ReadonlyArray<string>;
  readonly stamp: string;
}

export const scanDesignFolder = (root: string): DesignScan => {
  const files = listDesignFiles(root, "").toSorted();
  const pages = files.filter(isDesignPage);
  if (pages.length > MAX_DESIGNS) {
    throw new Error(`${root} holds ${pages.length} HTML files. Choose a folder with at most ${MAX_DESIGNS}`);
  }
  return { pages, stamp: files.map((path) => `${path}:${lstatSync(join(root, path)).ctimeMs}`).join() };
};
