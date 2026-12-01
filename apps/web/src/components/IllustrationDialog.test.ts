import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IllustrationFullSize } from "./IllustrationDialog";

describe("IllustrationFullSize", () => {
  const url = "data:image/svg+xml;charset=utf-8,%3Csvg";
  const html = renderToStaticMarkup(
    createElement(IllustrationFullSize, { url, alt: "Flow", natural: { width: 640, height: 400 } }),
  );

  it("fits the image to the body without shrinking it below natural size", () => {
    const img = /<img[^>]*>/.exec(html)?.[0] ?? "";
    expect(img).toContain(`src="${url}"`);
    expect(img).toContain('alt="Flow"');
    const classes = /class="([^"]*)"/.exec(img)?.[1]?.split(" ") ?? [];
    expect(classes).toEqual(
      expect.arrayContaining(["object-contain", "h-full", "w-full", "max-w-none"]),
    );
    expect(img).toContain("min-width:640px");
    expect(img).toContain("min-height:400px");
  });

  it("scrolls a body with a definite height", () => {
    const body = /^<div class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(body).toContain("overflow-auto");
    expect(body).toContain("h-[calc(");
    expect(body).not.toContain("max-h-");
  });

  it("never inlines the svg", () => {
    expect(html).not.toContain("<svg");
  });
});
