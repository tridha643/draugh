// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { trackSoftKeyboard } from "./softKeyboard";

it("reports the height the keyboard covers and undoes the scroll iOS leaves behind", () => {
  const visible = Object.assign(new EventTarget(), { height: 714, offsetTop: 0, scale: 1 });
  vi.stubGlobal("visualViewport", visible);
  vi.stubGlobal("innerHeight", 714);
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  const keyboard = () => document.documentElement.style.getPropertyValue("--keyboard");
  const show = (next: Partial<typeof visible>) => {
    Object.assign(visible, next);
    visible.dispatchEvent(new Event("resize"));
  };
  trackSoftKeyboard();

  show({ height: 378 });
  expect(keyboard()).toBe("336px");
  show({ offsetTop: 100 });
  expect(keyboard()).toBe("236px");
  expect(scrollTo).not.toHaveBeenCalled();
  show({ height: 714, offsetTop: 24 });
  expect(keyboard()).toBe("0px");
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);

  show({ height: 660, offsetTop: 0 });
  expect(keyboard(), "a collapsing address bar is not a keyboard").toBe("0px");
  show({ height: 357, offsetTop: 200, scale: 2 });
  expect(keyboard(), "a zoomed page is not a keyboard").toBe("0px");
  show({ height: 189 });
  expect(keyboard(), "a keyboard over a zoomed page still counts").toBe("336px");
});
