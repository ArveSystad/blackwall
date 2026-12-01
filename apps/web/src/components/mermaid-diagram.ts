import type { MermaidConfig } from "mermaid";
import type { Theme } from "../theme";
import { parseSvg, svgDataUrl } from "./svg-illustration";

/** Largest ```mermaid fence, in UTF-8 bytes, that chat draws; Mermaid's default `maxTextSize`. */
export const MAX_MERMAID_BYTES = 50_000;

/** The trimmed source of a ```mermaid fence chat may draw, or null to keep it as code. */
export function mermaidFence(language: string | undefined, source: string): string | null {
  if (language !== "mermaid") return null;
  const trimmed = source.trim();
  if (trimmed === "") return null;
  if (new TextEncoder().encode(source).length > MAX_MERMAID_BYTES) return null;
  return trimmed;
}

/**
 * Mermaid's base-theme colours per app theme. A diagram loads through `<img>`, which can't read
 * CSS variables, so these values must track the tokens in styles.css (`--code-bg`, `--bg-*`,
 * `--fg-strong`, `--cyan`, `--magenta`, `--st-done` and the washes).
 */
export const MERMAID_THEMES: Record<Theme, Record<string, string | boolean>> = {
  dark: {
    darkMode: true,
    background: "#0c0b1c",
    mainBkg: "#161330",
    primaryColor: "#161330",
    primaryTextColor: "#ebe8f7",
    primaryBorderColor: "#2ee6ff",
    lineColor: "#2ee6ff",
    secondaryColor: "#2a1236",
    secondaryTextColor: "#ebe8f7",
    secondaryBorderColor: "#ff3dcf",
    tertiaryColor: "#10261f",
    tertiaryTextColor: "#ebe8f7",
    tertiaryBorderColor: "#5cd69a",
    textColor: "#ebe8f7",
    noteBkgColor: "#2a1236",
    noteTextColor: "#ebe8f7",
    noteBorderColor: "#ff3dcf",
  },
  light: {
    darkMode: false,
    background: "#f6f7f9",
    mainBkg: "#ffffff",
    primaryColor: "#ffffff",
    primaryTextColor: "#111118",
    primaryBorderColor: "#1d6fe0",
    lineColor: "#1d6fe0",
    secondaryColor: "#fdf0f7",
    secondaryTextColor: "#111118",
    secondaryBorderColor: "#c4167c",
    tertiaryColor: "#e9fbee",
    tertiaryTextColor: "#111118",
    tertiaryBorderColor: "#1a7f37",
    textColor: "#111118",
    noteBkgColor: "#fdf0f7",
    noteTextColor: "#111118",
    noteBorderColor: "#c4167c",
  },
};

/**
 * Strict mode HTML-encodes labels and drops `click` callbacks; SVG text labels (no
 * `<foreignObject>`) and natural sizes suit an `<img>`. The `<img>` can't load web fonts, so
 * Mermaid measures with the same generic family the image draws with.
 */
export function mermaidConfig(theme: Theme): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: MERMAID_THEMES[theme],
    htmlLabels: false,
    flowchart: { htmlLabels: false, useMaxWidth: false },
    sequence: { useMaxWidth: false },
    maxTextSize: MAX_MERMAID_BYTES,
    fontFamily: "sans-serif",
  };
}

/**
 * Mermaid's svg as a well-formed XML document an `<img>` can load, or null. Mermaid serialises as
 * HTML (`<br>`, unquoted entities), so it is re-serialised as XML and then checked like an svg fence.
 */
export function toXmlSvg(html: string): { xml: string; title: string | null } | null {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") return null;
  const svg = new DOMParser().parseFromString(html, "text/html").querySelector("svg");
  if (!svg) return null;
  // An <img> falls back to 300×150 without explicit sizes; take them from the viewBox.
  const box = svg
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box?.length === 4 && box.every(Number.isFinite)) {
    const absolute = /^\d+(\.\d+)?(px)?$/;
    if (!absolute.test(svg.getAttribute("width") ?? "")) svg.setAttribute("width", String(box[2]));
    if (!absolute.test(svg.getAttribute("height") ?? "")) {
      svg.setAttribute("height", String(box[3]));
    }
  }
  const xml = new XMLSerializer().serializeToString(svg);
  const parsed = parseSvg(xml);
  return parsed ? { xml, title: parsed.title } : null;
}

/** A drawn diagram: an `<img>`-loadable data URL and its alt text. */
export type MermaidDiagram = { url: string; alt: string };

/** The part of Mermaid's API the renderer uses. */
export interface MermaidApi {
  initialize(config: MermaidConfig): void;
  parse(text: string, options: { suppressErrors: true }): Promise<unknown>;
  render(id: string, text: string): Promise<{ svg: string }>;
}

export interface MermaidRenderer {
  /** The diagram for `source`, or null when it doesn't parse or can't render here. */
  render(source: string, theme: Theme): Promise<MermaidDiagram | null>;
  /** A settled render: the diagram, null for a failure, undefined when not rendered or pending. */
  peek(source: string, theme: Theme): MermaidDiagram | null | undefined;
}

const CACHE_SIZE = 50;

/**
 * A renderer that loads Mermaid on the first render, so it stays in its own chunk. Renders run one
 * at a time, since `initialize` is global, and results are cached per theme and source.
 */
export function createMermaidRenderer(
  load: () => Promise<MermaidApi> = () => import("mermaid").then((m) => m.default),
): MermaidRenderer {
  let loading: Promise<MermaidApi> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let next = 0;
  const promises = new Map<string, Promise<MermaidDiagram | null>>();
  const settled = new Map<string, MermaidDiagram | null>();

  async function draw(source: string, theme: Theme): Promise<MermaidDiagram | null> {
    if (typeof DOMParser === "undefined") return null;
    let mermaid: MermaidApi;
    try {
      loading ??= load();
      mermaid = await loading;
    } catch {
      loading = undefined;
      return null;
    }
    mermaid.initialize(mermaidConfig(theme));
    try {
      if ((await mermaid.parse(source, { suppressErrors: true })) === false) return null;
    } catch {
      return null;
    }
    const id = `bw-mermaid-${next++}`;
    let svg: string;
    try {
      ({ svg } = await mermaid.render(id, source));
    } catch {
      // A failed render can leave its measuring node behind.
      if (typeof document !== "undefined") {
        for (const leftover of [id, `d${id}`]) document.getElementById(leftover)?.remove();
      }
      return null;
    }
    const checked = toXmlSvg(svg);
    if (!checked) return null;
    return { url: svgDataUrl(checked.xml), alt: checked.title ?? "Diagram" };
  }

  const key = (source: string, theme: Theme) => `${theme}\n${source}`;

  return {
    render(source, theme) {
      const k = key(source, theme);
      const cached = promises.get(k);
      if (cached) return cached;
      const promise = queue.then(() => draw(source, theme)).catch(() => null);
      queue = promise;
      promises.set(k, promise);
      if (promises.size > CACHE_SIZE) {
        const oldest = promises.keys().next().value;
        if (oldest !== undefined) {
          promises.delete(oldest);
          settled.delete(oldest);
        }
      }
      void promise.then((result) => {
        if (promises.get(k) === promise) settled.set(k, result);
      });
      return promise;
    },
    peek(source, theme) {
      return settled.get(key(source, theme));
    },
  };
}

let renderer = createMermaidRenderer();

/** Draws a diagram with the shared renderer; see {@link MermaidRenderer.render}. */
export function renderMermaid(source: string, theme: Theme): Promise<MermaidDiagram | null> {
  return renderer.render(source, theme);
}

/** A settled diagram from the shared renderer; see {@link MermaidRenderer.peek}. */
export function peekMermaid(source: string, theme: Theme): MermaidDiagram | null | undefined {
  return renderer.peek(source, theme);
}

/** Swaps the shared renderer, so tests can prime it without loading Mermaid. */
export function setMermaidRendererForTests(next: MermaidRenderer): void {
  renderer = next;
}
