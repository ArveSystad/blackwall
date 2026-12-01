import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_MERMAID_BYTES,
  createMermaidRenderer,
  mermaidConfig,
  mermaidFence,
  type MermaidApi,
} from "./mermaid-diagram";

/** A browser-like DOMParser/XMLSerializer pair: the html parse yields an svg the XML check accepts. */
function stubDom() {
  class FakeSvg {
    attributes = new Map<string, string>();
    constructor(readonly markup: string) {}
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    }
  }
  vi.stubGlobal(
    "DOMParser",
    class {
      parseFromString(source: string, type: string) {
        if (type === "text/html") return { querySelector: () => new FakeSvg(source) };
        const title = /<title>([^<]*)<\/title>/.exec(source)?.[1];
        return {
          documentElement: {
            localName: "svg",
            namespaceURI: "http://www.w3.org/2000/svg",
            children: title === undefined ? [] : [{ localName: "title", textContent: title }],
          },
          getElementsByTagName: () => [],
        };
      }
    },
  );
  vi.stubGlobal(
    "XMLSerializer",
    class {
      serializeToString(node: FakeSvg) {
        return node.markup;
      }
    },
  );
}

/** A fake Mermaid whose calls are logged in order. */
function fakeMermaid(overrides: Partial<MermaidApi> = {}) {
  const log: string[] = [];
  const api = {
    initialize: vi.fn((config: unknown) => {
      void config;
      log.push("initialize");
    }),
    parse: vi.fn(async () => {
      log.push("parse");
      return { diagramType: "flowchart" } as unknown;
    }),
    render: vi.fn(async (id: string, text: string) => {
      await Promise.resolve();
      log.push(`render ${text}`);
      return { svg: `<svg id="${id}"><title>${text}</title></svg>` };
    }),
    ...overrides,
  };
  const load = vi.fn(async () => api as MermaidApi);
  return { api, load, log };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mermaidFence", () => {
  it("returns the trimmed source of a mermaid fence", () => {
    expect(mermaidFence("mermaid", "\ngraph TD\n  a --> b\n\n")).toBe("graph TD\n  a --> b");
  });

  it("keeps other languages, empty and oversized blocks as code", () => {
    expect(mermaidFence("ts", "graph TD")).toBeNull();
    expect(mermaidFence(undefined, "graph TD")).toBeNull();
    expect(mermaidFence("mermaid", "  \n")).toBeNull();
    expect(mermaidFence("mermaid", `graph TD\n${"a".repeat(MAX_MERMAID_BYTES)}`)).toBeNull();
  });
});

describe("mermaidConfig", () => {
  it("draws in strict mode with SVG text labels", () => {
    const config = mermaidConfig("dark");
    expect(config.securityLevel).toBe("strict");
    expect(config.startOnLoad).toBe(false);
    expect(config.htmlLabels).toBe(false);
    expect(config.flowchart?.htmlLabels).toBe(false);
  });
});

describe("createMermaidRenderer", () => {
  it("loads Mermaid only on the first render, once", async () => {
    stubDom();
    const { api, load } = fakeMermaid();
    const renderer = createMermaidRenderer(load);
    expect(load).not.toHaveBeenCalled();
    await renderer.render("graph TD\na-->b", "dark");
    await renderer.render("graph TD\nb-->c", "dark");
    expect(load).toHaveBeenCalledTimes(1);
    expect(api.initialize).toHaveBeenCalledWith(mermaidConfig("dark"));
  });

  it("returns an svg data URL with the title as alt", async () => {
    stubDom();
    const renderer = createMermaidRenderer(fakeMermaid().load);
    expect(await renderer.render("Flow", "dark")).toEqual({
      url: expect.stringMatching(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/),
      alt: "Flow",
    });
  });

  it("falls back to Diagram without a title", async () => {
    stubDom();
    const { load } = fakeMermaid({ render: async (id) => ({ svg: `<svg id="${id}"></svg>` }) });
    expect((await createMermaidRenderer(load).render("graph TD", "dark"))?.alt).toBe("Diagram");
  });

  it("gives null without rendering when the source doesn't parse", async () => {
    stubDom();
    const { api, load } = fakeMermaid({ parse: async () => false });
    expect(await createMermaidRenderer(load).render("nonsense", "dark")).toBeNull();
    expect(api.render).not.toHaveBeenCalled();
  });

  it("gives null when the render throws", async () => {
    stubDom();
    const { load } = fakeMermaid({
      render: async () => {
        throw new Error("boom");
      },
    });
    expect(await createMermaidRenderer(load).render("graph TD", "dark")).toBeNull();
  });

  it("gives null without a DOMParser", async () => {
    const { load } = fakeMermaid();
    expect(await createMermaidRenderer(load).render("graph TD", "dark")).toBeNull();
  });

  it("renders a source once per theme", async () => {
    stubDom();
    const { api, load } = fakeMermaid();
    const renderer = createMermaidRenderer(load);
    const first = await renderer.render("graph TD", "dark");
    expect(await renderer.render("graph TD", "dark")).toBe(first);
    expect(api.render).toHaveBeenCalledTimes(1);
    await renderer.render("graph TD", "light");
    expect(api.render).toHaveBeenCalledTimes(2);
    expect(api.initialize).toHaveBeenLastCalledWith(mermaidConfig("light"));
  });

  it("peeks only settled renders", async () => {
    stubDom();
    const renderer = createMermaidRenderer(fakeMermaid().load);
    expect(renderer.peek("A", "dark")).toBeUndefined();
    const pending = renderer.render("A", "dark");
    expect(renderer.peek("A", "dark")).toBeUndefined();
    const result = await pending;
    expect(renderer.peek("A", "dark")).toBe(result);
    expect(renderer.peek("A", "light")).toBeUndefined();
  });

  it("peeks null after a failed render", async () => {
    stubDom();
    const renderer = createMermaidRenderer(fakeMermaid({ parse: async () => false }).load);
    await renderer.render("bad", "dark");
    expect(renderer.peek("bad", "dark")).toBeNull();
  });

  it("evicts the oldest entry past 50", async () => {
    stubDom();
    const renderer = createMermaidRenderer(fakeMermaid().load);
    for (let i = 0; i < 51; i++) await renderer.render(`S${i}`, "dark");
    expect(renderer.peek("S0", "dark")).toBeUndefined();
    expect(renderer.peek("S1", "dark")).not.toBeUndefined();
    expect(renderer.peek("S50", "dark")).not.toBeUndefined();
  });

  it("runs renders one at a time", async () => {
    stubDom();
    const { load, log } = fakeMermaid();
    const renderer = createMermaidRenderer(load);
    await Promise.all([renderer.render("A", "dark"), renderer.render("B", "light")]);
    expect(log).toEqual(["initialize", "parse", "render A", "initialize", "parse", "render B"]);
  });
});
