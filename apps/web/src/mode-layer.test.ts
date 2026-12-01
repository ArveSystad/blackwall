import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModeLayerContext, useModeLayerActive } from "./mode-layer";

function Probe() {
  return createElement("span", null, useModeLayerActive() ? "active" : "hidden");
}

describe("useModeLayerActive", () => {
  it("is active outside any layer, e.g. in the top bar", () => {
    expect(renderToStaticMarkup(createElement(Probe))).toBe("<span>active</span>");
  });

  it("follows the layer it sits in", () => {
    const inLayer = (active: boolean) =>
      renderToStaticMarkup(
        createElement(ModeLayerContext, { value: active }, createElement(Probe)),
      );
    expect(inLayer(true)).toBe("<span>active</span>");
    expect(inLayer(false)).toBe("<span>hidden</span>");
  });
});
