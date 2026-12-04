import type { Element as HastElement, Root as HastRoot } from "hast";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ElementType,
  type JSX,
  type MouseEvent,
} from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { headingSlug } from "../code-view";
import { cn } from "../lib/utils";
import { useTheme } from "../theme";
import { codeBlock } from "./classes";
import { IllustrationDialog } from "./IllustrationDialog";
import { mermaidFence, peekMermaid, renderMermaid, type MermaidDiagram } from "./mermaid-diagram";
import { codeLanguage, svgDataUrl, svgIllustration } from "./svg-illustration";
import { Button } from "./ui/button";

/** True inside a fenced block, so `code` drops its inline chip styling. */
const InPre = createContext(false);

/**
 * Set when ```svg and ```mermaid fences show as illustrations; null keeps them as code. Without
 * `controls` (a streaming or hidden copy) an illustration shows only its image.
 */
const Illustrations = createContext<{
  onResize?: (() => void) | undefined;
  controls: boolean;
} | null>(null);

/** How a rendered repo file resolves its links and images; see {@link MarkdownRenderer}. */
export interface MarkdownLinks {
  /** A repo link: its in-app href and how to open it; null leaves it external. */
  link(href: string): { href: string; open: () => void } | { anchor: string } | null;
  /** The URL an image loads from; null keeps the sanitised src. */
  image(src: string): string | null;
}

/** Set in the Code view so repo links stay in the app and repo images load. */
const Links = createContext<MarkdownLinks | null>(null);

/** The plain text inside a hast node. */
function textOf(node: HastElement["children"][number]): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textOf).join("");
  return "";
}

const HEADING = /^h[1-6]$/;

/**
 * A rehype plugin giving each heading the id `md-<slug>` (GitHub-style, `-1`,
 * `-2` for repeats), so `#slug` links can scroll to it. The prefix keeps the ids
 * clear of the app's own.
 */
function headingIds() {
  return (tree: HastRoot) => {
    const seen = new Map<string, number>();
    const walk = (node: HastRoot | HastElement) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (HEADING.test(child.tagName)) {
          const base = headingSlug(textOf(child));
          const count = seen.get(base) ?? 0;
          seen.set(base, count + 1);
          child.properties.id = `md-${count === 0 ? base : `${base}-${count}`}`;
        } else walk(child);
      }
    };
    walk(tree);
  };
}

/** A plain left click, which a same-tab link may take over. */
function plainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * How far past its natural size an illustration may grow inline. Inline only: the full-size
 * dialog fits the image to the window without a cap.
 */
const MAX_UPSCALE = 1.5;

/** The language and text of a fenced block's hast `pre`, or null when it holds no `code`. */
function fence(
  node: HastElement | undefined,
): { language: string | undefined; source: string } | null {
  const child = node?.children.find((c): c is HastElement => c.type === "element");
  if (child?.tagName !== "code") return null;
  const source = child.children.map((c) => (c.type === "text" ? c.value : "")).join("");
  return { language: codeLanguage(child.properties.className), source };
}

/** A fenced block's source as plain code, the way the normal fence path renders it. */
function CodeFence({ source, language }: { source: string; language: string }) {
  return (
    <InPre.Provider value={true}>
      <pre className={cn(codeBlock, fencePre)}>
        <code className={`language-${language}`}>{source}</code>
      </pre>
    </InPre.Provider>
  );
}

/**
 * An illustration drawn as an image, with "See full size" and Source buttons when `controls` is
 * set. Once loaded it fills the log's width up to {@link MAX_UPSCALE} times its natural size,
 * keeping its aspect ratio, capped at 70vh. The SVG only ever loads through `<img>` from a data
 * URL, so it can't run script or fetch anything; the markup never enters the DOM. The full-size
 * dialog reuses the same data URL.
 */
function IllustrationFigure({
  url,
  alt,
  source,
  language,
  controls,
  onResize,
}: {
  url: string;
  alt: string;
  source: string;
  language: string;
  controls: boolean;
  onResize?: (() => void) | undefined;
}) {
  const [showSource, setShowSource] = useState(false);
  const [fullSize, setFullSize] = useState(false);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const onResizeRef = useRef(onResize);
  useEffect(() => {
    onResizeRef.current = onResize;
  }, [onResize]);
  // The Source toggle and the button row change the height; skip the mount run, which changes
  // nothing.
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) onResizeRef.current?.();
    mounted.current = true;
  }, [showSource, controls]);
  // The loaded image takes its larger size once `natural` commits; report it after that layout.
  useLayoutEffect(() => {
    if (natural) onResizeRef.current?.();
  }, [natural]);

  return (
    <figure className="bw-illustration bw-chamfer-box m-0 flex flex-col gap-1.5 bg-code p-2 [--bw-chamfer-line:var(--border)]">
      {controls && (
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={natural === null}
            onClick={() => setFullSize(true)}
          >
            See full size
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={showSource}
            onClick={() => setShowSource((shown) => !shown)}
          >
            Source
          </Button>
        </div>
      )}
      {controls && showSource ? (
        <CodeFence source={source} language={language} />
      ) : (
        <img
          src={url}
          alt={alt}
          onLoad={(event) => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            setNatural((was) =>
              was?.width === width && was.height === height ? was : { width, height },
            );
          }}
          style={natural ? { maxWidth: `min(100%, ${natural.width * MAX_UPSCALE}px)` } : undefined}
          className={cn(
            "block h-auto max-h-[70vh] self-center",
            natural ? "w-full object-contain" : "w-auto max-w-full",
          )}
        />
      )}
      {controls && fullSize && natural && (
        <IllustrationDialog
          url={url}
          alt={alt}
          natural={natural}
          onClose={() => setFullSize(false)}
        />
      )}
    </figure>
  );
}

/** A ```svg fence drawn as an image; see {@link IllustrationFigure}. */
function SvgFigure({
  source,
  alt,
  controls,
  onResize,
}: {
  source: string;
  alt: string;
  controls: boolean;
  onResize?: (() => void) | undefined;
}) {
  const url = useMemo(() => svgDataUrl(source), [source]);
  return (
    <IllustrationFigure
      url={url}
      alt={alt}
      source={source}
      language="svg"
      controls={controls}
      onResize={onResize}
    />
  );
}

/** How long a changing source (a streaming draft) must settle before it is drawn again. */
const MERMAID_SETTLE_MS = 200;

/**
 * A ```mermaid fence drawn as an image in the current theme's colours. Mermaid loads on the first
 * diagram; a diagram already drawn this session shows on the first paint. While a new source or
 * theme is drawing, the last good diagram stays; a source that doesn't parse shows as code.
 */
function MermaidFigure({
  source,
  controls,
  onResize,
}: {
  source: string;
  controls: boolean;
  onResize?: (() => void) | undefined;
}) {
  const theme = useTheme();
  const key = `${theme}\n${source}`;
  const hit = peekMermaid(source, theme);
  const [shown, setShown] = useState<{ diagram: MermaidDiagram; source: string } | undefined>(() =>
    hit ? { diagram: hit, source } : undefined,
  );
  const [failed, setFailed] = useState<string | undefined>(undefined);
  // Keep the last good diagram current when a cached one shows straight away.
  if (hit && shown?.diagram !== hit) setShown({ diagram: hit, source });

  const drawnSource = useRef(source);
  useEffect(() => {
    // Only a changed source waits (it may still be streaming); a mount or theme switch draws now.
    const wait = drawnSource.current !== source;
    drawnSource.current = source;
    if (peekMermaid(source, theme) !== undefined) return;
    let live = true;
    const draw = () => {
      void renderMermaid(source, theme).then((diagram) => {
        if (!live) return;
        if (diagram) setShown({ diagram, source });
        else setFailed(`${theme}\n${source}`);
      });
    };
    if (!wait) {
      draw();
      return () => {
        live = false;
      };
    }
    const timer = setTimeout(draw, MERMAID_SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [source, theme]);

  const current = hit ? { diagram: hit, source } : hit === null || failed === key ? null : shown;
  if (!current) return <CodeFence source={source} language="mermaid" />;
  return (
    <IllustrationFigure
      url={current.diagram.url}
      alt={current.diagram.alt}
      source={current.source}
      language="mermaid"
      controls={controls}
      onResize={onResize}
    />
  );
}

/** Drops react-markdown's hast `node` prop so it never reaches the DOM. */
function domProps<P extends ExtraProps>(props: P): Omit<P, "node"> {
  const rest = { ...props };
  delete rest.node;
  return rest;
}

/** A react-markdown renderer for `Tag` with fixed token classes. */
function styled<T extends keyof JSX.IntrinsicElements>(Tag: T, className: string) {
  return function Styled(props: ComponentProps<T> & ExtraProps) {
    const Element = Tag as ElementType;
    return <Element {...domProps(props)} className={cn(className, props.className)} />;
  };
}

/** Fenced blocks inside Markdown: the shared code block, a touch larger, with the accent line. */
const fencePre = "text-prose-mono [--bw-chamfer-line:var(--md-rule)]";
const heading = "m-0 font-semibold [&:not(:first-child)]:mt-3";
const minorHeading = cn(heading, "text-prose text-foreground-strong");
const cell = "border border-border px-2 py-1 text-left";

const components: Components = {
  h1: styled("h1", cn(heading, "border-b border-md-rule pb-1 text-prose-h1 text-md-h1")),
  h2: styled("h2", cn(heading, "text-prose-h2 text-md-h2")),
  h3: styled("h3", cn(heading, "text-prose-h3 text-md-h3")),
  h4: styled("h4", minorHeading),
  h5: styled("h5", minorHeading),
  h6: styled("h6", minorHeading),
  p: styled("p", "m-0"),
  ul: styled("ul", "m-0 flex list-disc flex-col gap-1.5 pl-[18px] marker:text-md-rule"),
  ol: styled("ol", "m-0 flex list-decimal flex-col gap-1.5 pl-[18px] marker:text-md-rule"),
  pre: function Pre(props) {
    const illustrations = useContext(Illustrations);
    const block = illustrations ? fence(props.node) : null;
    const language = block?.language;
    const source = block?.source ?? "";
    const svg = useMemo(
      () => (illustrations ? svgIllustration(language, source) : null),
      [illustrations, language, source],
    );
    if (svg && illustrations)
      return (
        <SvgFigure
          source={svg.source}
          alt={svg.alt}
          controls={illustrations.controls}
          onResize={illustrations.onResize}
        />
      );
    const mermaid = illustrations ? mermaidFence(language, source) : null;
    if (mermaid !== null && illustrations)
      return (
        <MermaidFigure
          source={mermaid}
          controls={illustrations.controls}
          onResize={illustrations.onResize}
        />
      );
    return (
      <InPre.Provider value={true}>
        <pre {...domProps(props)} className={cn(codeBlock, fencePre)} />
      </InPre.Provider>
    );
  },
  code: function Code(props) {
    const inPre = useContext(InPre);
    return (
      <code
        {...domProps(props)}
        className={cn(
          !inPre && "bg-code-inline px-1 font-mono text-prose-mono text-md-code",
          props.className,
        )}
      />
    );
  },
  a: function Link(props) {
    const links = useContext(Links);
    const href = props.href;
    const target = links && typeof href === "string" ? links.link(href) : null;
    if (target && "anchor" in target) {
      return (
        <a
          {...domProps(props)}
          href={`#${target.anchor}`}
          className="text-primary underline"
          onClick={(event) => {
            if (!plainClick(event)) return;
            event.preventDefault();
            document.getElementById(`md-${target.anchor}`)?.scrollIntoView({ block: "start" });
          }}
        />
      );
    }
    if (target) {
      return (
        <a
          {...domProps(props)}
          href={target.href}
          className="text-primary underline"
          onClick={(event) => {
            if (!plainClick(event)) return;
            event.preventDefault();
            target.open();
          }}
        />
      );
    }
    return (
      <a {...domProps(props)} className="text-primary underline" target="_blank" rel="noreferrer" />
    );
  },
  img: function Image(props) {
    const links = useContext(Links);
    const src = typeof props.src === "string" ? props.src : undefined;
    return (
      <img
        {...domProps(props)}
        src={(src !== undefined ? links?.image(src) : null) ?? src}
        alt={props.alt ?? ""}
        loading="lazy"
        className="h-auto max-w-full"
      />
    );
  },
  blockquote: styled("blockquote", "m-0 border-l-2 border-md-rule pl-3 text-muted-foreground"),
  table: (props) => (
    <div className="overflow-x-auto">
      <table {...domProps(props)} className="border-collapse" />
    </div>
  ),
  th: styled("th", cn(cell, "font-semibold")),
  td: styled("td", cell),
  hr: styled("hr", "m-0 w-full border-md-rule"),
  strong: styled("strong", "font-semibold text-foreground-strong"),
};

/**
 * Agent-written markdown in token styles. Raw HTML is deliberately not rendered. With
 * `illustrations`, well-formed ```svg fences and ```mermaid diagrams show as an `<img>`,
 * never as inline markup; `illustrationControls` adds their "See full size" and Source buttons.
 * With `links` (the Code view only), headings get `md-<slug>` ids, repo links open in the app,
 * `#heading` links scroll and repo images load through `links.image`; every href and src is
 * still cleaned by react-markdown's default URL transform first. Without it, links open in a new
 * tab and headings have no ids.
 */
export function MarkdownRenderer({
  children,
  className,
  illustrations = false,
  illustrationControls = true,
  onIllustrationResize,
  links,
  muted = false,
}: {
  children: string;
  className?: string;
  /** How repo links and images resolve; see {@link MarkdownLinks}. */
  links?: MarkdownLinks | undefined;
  illustrations?: boolean;
  /** Whether illustrations get their buttons; off for a streaming or hidden copy. */
  illustrationControls?: boolean;
  /** Called when an illustration's height changes (image loaded, Source toggled). */
  onIllustrationResize?: (() => void) | undefined;
  /**
   * Dims the whole block (a settled finding): every token-coloured child, headings and code
   * included, follows the faint text colour through `.bw-md-muted`. Links keep their colour.
   */
  muted?: boolean;
}) {
  const context = useMemo(
    () =>
      illustrations ? { onResize: onIllustrationResize, controls: illustrationControls } : null,
    [illustrations, illustrationControls, onIllustrationResize],
  );
  return (
    <div
      className={cn(
        "flex flex-col gap-2.5 text-prose text-foreground",
        muted && "bw-md-muted text-faint",
        className,
      )}
    >
      <Illustrations.Provider value={context}>
        <Links.Provider value={links ?? null}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={links ? [headingIds] : []}
            components={components}
          >
            {children}
          </ReactMarkdown>
        </Links.Provider>
      </Illustrations.Provider>
    </div>
  );
}
