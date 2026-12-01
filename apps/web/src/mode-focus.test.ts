import { afterEach, describe, expect, it } from "vitest";
import { clearModeFocus, peekModeFocus, requestModeFocus, takeModeFocus } from "./mode-focus";

describe("mode focus requests", () => {
  afterEach(clearModeFocus);

  it("is taken once, by the requested mode only", () => {
    requestModeFocus("discover");
    expect(takeModeFocus("work")).toBe(false);
    expect(peekModeFocus()).toBe("discover");
    expect(takeModeFocus("discover")).toBe(true);
    expect(takeModeFocus("discover")).toBe(false);
    expect(peekModeFocus()).toBeNull();
  });

  it("is dropped by clear", () => {
    requestModeFocus("work");
    clearModeFocus();
    expect(takeModeFocus("work")).toBe(false);
  });
});
