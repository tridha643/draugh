import { isPropValues, type CardProps, type PropValues } from "../../../src/domain/card-props";
import { isObj } from "./loose";

export interface PropView {
  readonly rev: number;
  readonly props: PropValues;
  readonly component?: { readonly id: string; readonly rev: number };
}

const isRev = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;

export const parsePropView = (v: unknown): PropView | undefined => {
  if (!isObj(v) || !isRev(v.rev) || !isPropValues(v.props)) return undefined;
  const { rev, props, component } = v;
  return isObj(component) && typeof component.id === "string" && isRev(component.rev)
    ? { rev, props, component: { id: component.id, rev: component.rev } }
    : { rev, props };
};

export function propView(rev: number, props: PropValues, main: PropView["component"]): PropView {
  return { rev, props, ...(main ? { component: { id: main.id, rev: main.rev } } : {}) };
}

export function shownView(rev: number, spec: CardProps | undefined, draft: Pick<PropView, "rev"> & { values: PropValues } | undefined): PropView {
  const props = spec && draft?.rev === rev ? draft.values : spec?.values ?? {};
  return propView(rev, props, spec?.component);
}
