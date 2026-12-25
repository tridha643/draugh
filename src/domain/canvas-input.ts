import type { AgentPrimitiveInput, Caller, CanvasShapeInput, ShapePatch } from "./api.ts";
import {
  agentColorOf,
  type AgentPrimitive,
  type CanvasShape,
  LineStyleFields,
  TextStyleFields,
} from "./canvas-shapes.ts";
import { freshId, shapeSeed } from "./canvas.ts";

export const withIds = <T extends { readonly id?: string }>(
  inputs: ReadonlyArray<T>,
  current: ReadonlyArray<{ readonly id: string }>,
  prefix: string,
): ReadonlyArray<{ readonly input: T; readonly id: string }> => {
  const taken = new Set([...current.map((c) => c.id), ...inputs.flatMap((i) => (i.id === undefined ? [] : [i.id]))]);
  return inputs.map((input) => {
    const id = input.id ?? freshId(prefix, taken);
    taken.add(id);
    return { input, id };
  });
};

type Family = "stroke" | "text" | "rough";

const familyOf = (shape: Pick<CanvasShape, "kind">): Family =>
  shape.kind === "stroke" || shape.kind === "text" ? shape.kind : "rough";

const SHARED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "id",
  "dx",
  "dy",
  "color",
  "strokeWidth",
  "opacity",
  "rotation",
  "sectionAnchor",
  "cardId",
  "parentId",
  "groupId",
  "locked",
]);
const FAMILY_PATCH_KEYS = {
  stroke: new Set(["size", "highlighter"]),
  text: new Set(["x", "y", "text", "size", ...Object.keys(TextStyleFields)]),
  rough: new Set([
    ...Object.keys(TextStyleFields),
    ...Object.keys(LineStyleFields),
    "label",
    "x1",
    "y1",
    "x2",
    "y2",
    "strokeStyle",
    "routing",
    "fillStyle",
    "curve",
    "startBinding",
    "endBinding",
  ]),
} satisfies Record<Family, ReadonlySet<string>>;

type PatchedShape = Pick<CanvasShape, "id" | "kind">;

export const strayPatchKeys = (shape: PatchedShape, patch: ShapePatch): string[] =>
  Object.keys(patch).filter((k) => !SHARED_PATCH_KEYS.has(k) && !FAMILY_PATCH_KEYS[familyOf(shape)].has(k));

export const strayPatchMessage = ({ id, kind }: PatchedShape, stray: ReadonlyArray<string>): string =>
  `shape ${id} is a ${kind}; ${stray.join(", ")} does not apply`;

export const toShape = (input: CanvasShapeInput, id: string, caller: Caller): CanvasShape => {
  const seed = input.seed ?? shapeSeed(id);
  return caller.kind === "agent" ? { ...input, id, seed, color: agentColorOf(input.color) } : { ...input, id, seed };
};

export const agentPrimitive = (input: AgentPrimitiveInput, id: string, caller: Caller): AgentPrimitive => {
  const { color, ...rest } = input;
  return { ...rest, id, color: agentColorOf(color), author: caller.instance };
};
