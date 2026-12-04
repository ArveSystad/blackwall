import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markdownForView } from "../code-view";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { createMermaidRenderer, setMermaidRendererForTests } from "./mermaid-diagram";

const render = (src: string) => renderToStaticMarkup(createElement(MarkdownRenderer, null, src));

describe("MarkdownRenderer", () => {
  it("renders headings without the literal hashes", () => {
    const html = render("## Goal");
    expect(html).toContain("<h2");
    expect(html).toContain("Goal</h2>");
    expect(html).not.toContain("##");
  });

  it("renders bullet lists", () => {
    expect(render("- a")).toMatch(/<ul[^>]*>\s*<li>a<\/li>\s*<\/ul>/);
  });

  it("styles inline code as a chip", () => {
    const classes = /<code class="([^"]*)">x<\/code>/.exec(render("use `x` here"))?.[1]?.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining(["bg-code-inline", "px-1", "text-code", "text-foreground-strong"]),
    );
  });

  it("renders fenced code as a block without the inline chip", () => {
    for (const src of ["```ts\nconst a = 1;\n```", "```\nplain\n```"]) {
      const html = render(src);
      expect(html).toMatch(/<pre[^>]*><code/);
      const code = /<code[^>]*>/.exec(html)?.[0] ?? "";
      expect(code).not.toContain("bg-code");
      expect(code).not.toContain("px-1");
      expect(code).not.toContain("text-foreground-strong");
    }
  });

  it("renders GFM tables", () => {
    expect(render("| a | b |\n| - | - |\n| 1 | 2 |")).toContain("<table");
  });

  it("does not render raw HTML", () => {
    const html = render("<script>alert(1)</script>");
    expect(html).not.toContain("<script");
  });

  it("opens links in a new tab", () => {
    const html = render("[docs](https://example.com)");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
  });
});

describe("MarkdownRenderer illustrations", () => {
  const svgFence = "```svg\n<svg viewBox='0 0 1 1'/>\n```";
  const illustrated = (src: string, illustrationControls?: boolean) =>
    renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        illustrations: true,
        ...(illustrationControls === undefined ? {} : { illustrationControls }),
        onIllustrationResize: vi.fn(),
        children: src,
      }),
    );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubParser() {
    vi.stubGlobal(
      "DOMParser",
      class {
        parseFromString() {
          return {
            documentElement: {
              localName: "svg",
              namespaceURI: "http://www.w3.org/2000/svg",
              children: [],
            },
            getElementsByTagName: () => [],
          };
        }
      },
    );
  }

  it("keeps svg fences as code without the prop", () => {
    stubParser();
    expect(render(svgFence)).toContain("<pre");
  });

  it("falls back to code without a DOMParser", () => {
    expect(illustrated(svgFence)).toContain("<pre");
  });

  it("frames a valid svg fence with See full size and Source", () => {
    stubParser();
    const html = illustrated(svgFence);
    expect(html).toContain('<figure class="bw-illustration');
    expect(html).toContain("Source");
    expect(html).toContain("See full size");
    expect(html).not.toContain("<pre");
    expect(html).not.toContain("<svg");
    expect(html).toContain('src="data:image/svg+xml;charset=utf-8,%3Csvg');
    const img = /<img[^>]*>/.exec(html)?.[0] ?? "";
    expect(img).toContain("max-h-[70vh]");
    expect(img).not.toContain("max-h-[480px]");
    // No natural size yet in a static render, so the full-size view is not ready.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>See full size<\/button>/);
    expect(html).not.toContain('role="dialog"');
  });

  it("draws only the image without controls", () => {
    stubParser();
    const html = illustrated(svgFence, false);
    expect(html).toContain("<img");
    expect(html).toContain('src="data:image/svg+xml;charset=utf-8,%3Csvg');
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Source");
    expect(html).not.toContain("See full size");
  });

  it("keeps other fences as code", () => {
    stubParser();
    expect(illustrated("```ts\nconst a = 1;\n```")).toContain("<pre");
  });

  describe("mermaid", () => {
    const mermaidFence = "```mermaid\ngraph TD\n  a --> b\n```";

    afterEach(() => {
      setMermaidRendererForTests(createMermaidRenderer());
    });

    it("keeps mermaid fences as code without the prop", () => {
      const html = render(mermaidFence);
      expect(html).toContain("<pre");
      expect(html).toContain("language-mermaid");
    });

    it("shows code until a diagram is drawn", () => {
      const html = illustrated(mermaidFence);
      expect(html).toContain("<pre");
      expect(html).toContain("language-mermaid");
      expect(html).not.toContain("<svg");
      expect(html).not.toContain("<img");
    });

    it("shows a diagram drawn earlier on the first paint", () => {
      const peek = vi.fn(() => ({ url: "data:image/svg+xml;charset=utf-8,%3Csvg", alt: "Flow" }));
      setMermaidRendererForTests({ peek, render: vi.fn() });
      const html = illustrated(mermaidFence);
      expect(peek).toHaveBeenCalledWith("graph TD\n  a --> b", "dark");
      expect(html).toContain("<img");
      expect(html).toContain('alt="Flow"');
      expect(html).toContain("Source");
      expect(html).toContain("See full size");
      expect(html).not.toContain("language-mermaid");
      expect(html).not.toContain("<svg");
    });

    it("shows code for a diagram that failed to draw", () => {
      setMermaidRendererForTests({ peek: () => null, render: vi.fn() });
      const html = illustrated(mermaidFence);
      expect(html).toContain("language-mermaid");
      expect(html).not.toContain("<img");
    });
  });
});

describe("MarkdownRenderer with front matter", () => {
  it("shows a Markdown file's front matter as a yaml block above the body", () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownRenderer, { children: markdownForView("---\na: 1\n---\n# Hi") }),
    );
    expect(html).toContain("language-yaml");
    expect(html).toContain("<h1");
  });
});
