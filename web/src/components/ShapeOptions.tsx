import { useRef } from "react";
import { ARROWHEADS, FILL_STYLES, TEXT_ALIGNS } from "../../../src/domain/geo";
import { isClosedShape, isLineShape, type RigShape } from "../engine/rigShapes";
import type { RigStylePatch } from "../engine/inkStyle";
import { TLDRAW_COLORS } from "../engine/tldrawColors";
import { TEXT_FONT_FAMILIES } from "../../../src/domain/text-fonts";

import { richTextMarks, toggleFormat, editRuns } from "../engine/richText";

function Choice<T extends string>({
  name,
  items,
  value,
  pick,
}: {
  name: string;
  items: readonly T[];
  value: T;
  pick: (value: T) => void;
}) {
  return (
    <label>
      {name}
      <select aria-label={name} value={value} onChange={(event) => pick(items[event.target.selectedIndex]!)}>
        {items.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
    </label>
  );
}

type PickStyle = (patch: RigStylePatch) => void;
function Typography({ shape, onPick }: { shape: Exclude<RigShape, { kind: "stroke" }>; onPick: PickStyle }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const plain = shape.kind === "text";
  const text = plain ? shape.text : (shape.label ?? "");
  const runs = shape.richText?.length ? shape.richText : [{ text }];
  return (
    <>
      <textarea
        aria-label={plain ? "Select text to format" : "Shape label"}
        ref={ref}
        readOnly={plain}
        rows={1}
        maxLength={plain ? 8000 : 500}
        value={text}
        placeholder="Add a label"
        onChange={(e) => onPick({ label: e.target.value, richText: editRuns(shape.richText, e.target.value) ?? [] })}
      />
      <div className="rig-tb__group">
        {richTextMarks.map((mark) => (
          <button
            key={mark}
            type="button"
            className="rig-tb__btn"
            aria-label={mark}
            title={mark}
            disabled={!text}
            aria-pressed={runs.every((run) => run[mark])}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const { selectionStart, selectionEnd } = ref.current!;
              const richText = toggleFormat(runs, mark, selectionStart, selectionEnd);
              if (richText.length <= 256) onPick({ richText });
            }}
          >
            {mark === "code" ? "<>" : mark[0]!.toUpperCase()}
          </button>
        ))}
      </div>
      {!plain && (
        <Choice
          name="Label font"
          items={TEXT_FONT_FAMILIES}
          value={shape.fontFamily ?? "tldraw"}
          pick={(fontFamily) => onPick({ fontFamily })}
        />
      )}
      <Choice
        name="Align"
        items={TEXT_ALIGNS}
        value={shape.align ?? (plain ? "start" : "middle")}
        pick={(align) => onPick({ align })}
      />
      {isClosedShape(shape) && (
        <>
          <Choice
            name="Vertical"
            items={TEXT_ALIGNS}
            value={shape.verticalAlign ?? "middle"}
            pick={(verticalAlign) => onPick({ verticalAlign })}
          />
          <label>
            <input
              type="checkbox"
              checked={!!shape.autoSize}
              onChange={(e) => onPick({ autoSize: e.target.checked })}
            />
            Grow to fit
          </label>
        </>
      )}
      <label>
        Text color
        <input
          type="color"
          value={shape.labelColor ?? "#1d1d1d"}
          onChange={(e) => onPick({ labelColor: e.target.value })}
        />
      </label>
    </>
  );
}

export function ShapeOptions({ shapes, onPick }: { shapes: readonly RigShape[]; onPick: PickStyle }) {
  const line = shapes.find(isLineShape);
  const box = shapes.find(isClosedShape);
  const pen = shapes.find((s) => s.kind === "stroke");
  const single = shapes.length === 1 ? shapes[0] : undefined;
  return (
    <div className="rig-options" role="group" aria-label="Shape options" onKeyDown={(event) => event.stopPropagation()}>
      <div className="rig-tb__group" aria-label="tldraw colors">
        {Object.entries(TLDRAW_COLORS).map(([name, color]) => (
          <button
            className="rig-tb__btn rig-tb__btn--dot"
            key={name}
            type="button"
            title={name}
            aria-label={name + " ink"}
            aria-pressed={shapes.every((s) => s.color === color)}
            onClick={() => onPick({ color })}
          >
            <span className="rig-tb__dot" style={{ backgroundColor: color }} />
          </button>
        ))}
      </div>
      {line && (
        <>
          <Choice
            name="Start"
            items={ARROWHEADS}
            value={line.arrowheadStart ?? "none"}
            pick={(arrowheadStart) => onPick({ arrowheadStart })}
          />
          <Choice
            name="End"
            items={ARROWHEADS}
            value={line.arrowheadEnd ?? (line.kind === "arrow" ? "arrow" : "none")}
            pick={(arrowheadEnd) => onPick({ arrowheadEnd })}
          />
        </>
      )}
      {box && (
        <Choice
          name="Fill"
          items={FILL_STYLES}
          value={box.fillStyle ?? (box.kind === "note" ? "solid" : "none")}
          pick={(fillStyle) => onPick({ fillStyle })}
        />
      )}
      {pen && (
        <label>
          <input
            type="checkbox"
            checked={!!pen.highlighter}
            onChange={(e) => onPick({ highlighter: e.target.checked })}
          />
          Highlighter
        </label>
      )}
      {single && single.kind !== "stroke" && <Typography key={single.id} shape={single} onPick={onPick} />}
    </div>
  );
}
