import {
  cardPropsIn,
  findDeclaration,
  parseInstance,
  resolveValues,
  scriptJson,
  type CardProps,
  type InstanceRef,
} from "./card-props.ts";

interface MainCard {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly rev: number;
  readonly content: string;
}

const NO_MAIN =
  '<p style="padding:16px;color:var(--color-text-secondary)">This instance’s main component is not on the board. Restore it from board history to bring this instance back with its values.</p>';

export const instanceProps = (ref: InstanceRef, main: MainCard | null): CardProps | null => {
  if (main === null) return null;
  const spec = cardPropsIn(main.content);
  return (
    spec && {
      controls: spec.controls,
      values: resolveValues(spec.controls, spec.values, ref.values),
      component: { id: main.id, title: main.title, rev: main.rev, values: spec.values, overrides: ref.values },
    }
  );
};

export const renderInstance = (ref: InstanceRef, main: MainCard | null): string => {
  if (main === null || main.kind !== "html" || parseInstance(main.content) !== null) return NO_MAIN;
  const props = instanceProps(ref, main);
  return props === null ? main.content : (findDeclaration(main.content)?.replace(scriptJson(props)) ?? main.content);
};
