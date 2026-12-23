import { Fragment, useEffect, useRef, type ReactElement } from "react";
import { isGesture, rowCombos, SHORTCUT_SECTIONS } from "../engine/shortcutSheet";
import { isApplePlatform } from "../engine/shortcuts";
import { Icon } from "../primitives/icons";

interface ShortcutsModalProps {
  readonly onClose: () => void;
  readonly leaving?: boolean;
}

export function ShortcutsModal({ onClose, leaving = false }: ShortcutsModalProps): ReactElement {
  const panelRef = useRef<HTMLDivElement>(null);
  const apple = isApplePlatform(navigator.platform);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className="shortcuts"
      data-shortcuts-modal=""
      data-leaving={leaving || undefined}
      inert={leaving}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "?") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="shortcuts__scrim" onPointerDown={onClose} />
      <div ref={panelRef} className="shortcuts__panel" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" tabIndex={-1}>
        <header className="shortcuts__head">
          <h2 id="shortcuts-title" className="shortcuts__title">
            Keyboard shortcuts
          </h2>
          <button type="button" className="shortcuts__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div className="shortcuts__body">
          <div className="shortcuts__columns">
            {SHORTCUT_SECTIONS.map((section) => (
              <section key={section.title} className="shortcuts__section" aria-label={section.title}>
                <h3 className="shortcuts__heading">{section.title}</h3>
                <dl className="shortcuts__rows">
                  {section.rows.map((row) => (
                    <div key={row.label} className="shortcuts__row">
                      <dt>{row.label}</dt>
                      <dd>
                        {rowCombos(row, apple).map((caps, i) => (
                          <Fragment key={caps.join(" ")}>
                            {i > 0 && <span className="shortcuts__or">{row.label.includes(" / ") ? "/" : "or"}</span>}
                            <span className="shortcuts__combo">
                              {caps.map((cap) => (isGesture(cap) ? <span key={cap}>{cap}</span> : <kbd key={cap}>{cap}</kbd>))}
                            </span>
                          </Fragment>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
