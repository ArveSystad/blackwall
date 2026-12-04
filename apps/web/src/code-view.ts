import type { RepoFile, RepoFileChange, RepoTreeFile } from "@blackwall/shared";
import { languageFor } from "./syntax";
import { parseDiff, type DiffLine } from "./task-view";

/** A file or folder in the Code view's tree. */
export type FileTreeNode =
  | { kind: "file"; name: string; path: string; change: RepoFileChange }
  | {
      kind: "folder";
      name: string;
      path: string;
      /** Changed files anywhere below the folder. */
      changed: number;
      children: FileTreeNode[];
    };

type Folder = Extract<FileTreeNode, { kind: "folder" }>;

/**
 * Nests repo-relative paths into folders. Each level lists folders first, then
 * files, each sorted case-insensitively.
 */
export function buildFileTree(files: readonly RepoTreeFile[]): FileTreeNode[] {
  const root: Folder = { kind: "folder", name: "", path: "", changed: 0, children: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let folder = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("/");
      let next = folder.children.find(
        (child): child is Folder => child.kind === "folder" && child.path === path,
      );
      if (!next) {
        next = { kind: "folder", name: parts[i]!, path, changed: 0, children: [] };
        folder.children.push(next);
      }
      folder = next;
    }
    folder.children.push({
      kind: "file",
      name: parts.at(-1)!,
      path: file.path,
      change: file.change,
    });
  }
  countAndSort(root);
  return root.children;
}

function countAndSort(folder: Folder): number {
  let changed = 0;
  for (const child of folder.children) {
    if (child.kind === "folder") changed += countAndSort(child);
    else if (child.change !== null) changed++;
  }
  folder.changed = changed;
  folder.children.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === "folder"
        ? -1
        : 1
      : a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  return changed;
}

/** The tree with only changed files and the folders that hold them. */
export function filterChanged(tree: readonly FileTreeNode[]): FileTreeNode[] {
  return tree.flatMap((node): FileTreeNode[] => {
    if (node.kind === "file") return node.change === null ? [] : [node];
    if (node.changed === 0) return [];
    return [{ ...node, children: filterChanged(node.children) }];
  });
}

/** The mono letter that marks a changed file in the tree. */
export function changeLetter(change: RepoFileChange): string {
  switch (change) {
    case "modified":
      return "M";
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "U";
    default:
      return "";
  }
}

/**
 * The lines to show for a file: its whole-file diff without the hunk header
 * when it has one, all added for an untracked file, otherwise numbered context.
 */
export function fileLines(file: Pick<RepoFile, "change" | "content" | "diff">): DiffLine[] {
  if (file.diff !== null) {
    const lines = parseDiff(file.diff)[0]?.lines ?? [];
    return lines
      .filter((line) => line.kind !== "hunk")
      .map((line) => ({ ...line, text: stripCr(line.text) }));
  }
  if (file.content === null || file.content === "") return [];
  const kind = file.change === "untracked" || file.change === "added" ? "add" : "ctx";
  const text = file.content.endsWith("\n") ? file.content.slice(0, -1) : file.content;
  return text.split("\n").map((line, i) => ({ kind, text: stripCr(line), line: i + 1 }));
}

function stripCr(text: string): string {
  return text.endsWith("\r") ? text.slice(0, -1) : text;
}

/** Whether the Code view can show the file as rendered Markdown (`.md`, `.markdown`). */
export function isMarkdownPath(path: string): boolean {
  return languageFor(path) === "markdown";
}

/** Where a link in a rendered repo Markdown file points. */
export type RepoHref =
  | { kind: "external" }
  | { kind: "anchor"; slug: string }
  | { kind: "file"; path: string; hash: string | null };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Resolves a link in the Markdown file `fromFile` the way a code host does: a
 * scheme or `//host` is external, `#x` (or the file itself plus `#x`) is an
 * anchor, a leading `/` starts at the repo root and anything else at the
 * file's folder. The query is dropped and segments are percent-decoded. A path
 * that climbs out of the repo, or resolves to nothing, stays external.
 */
export function resolveRepoHref(fromFile: string, href: string): RepoHref {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return { kind: "external" };
  const hashAt = href.indexOf("#");
  const hash = hashAt === -1 ? null : href.slice(hashAt + 1);
  const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
  const target = beforeHash.split("?")[0]!;
  if (target === "") {
    return hash !== null && hash !== ""
      ? { kind: "anchor", slug: decodeSegment(hash) }
      : { kind: "external" };
  }
  const base = target.startsWith("/") ? [] : fromFile.split("/").slice(0, -1);
  const parts = [...base];
  for (const raw of target.split("/")) {
    const segment = decodeSegment(raw);
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return { kind: "external" };
      parts.pop();
    } else parts.push(segment);
  }
  if (parts.length === 0) return { kind: "external" };
  const path = parts.join("/");
  if (path === fromFile && hash) return { kind: "anchor", slug: decodeSegment(hash) };
  return { kind: "file", path, hash: hash || null };
}

/**
 * A GitHub-style heading slug: lowercased, anything but letters, numbers,
 * spaces, `-` and `_` dropped, spaces turned into `-`. Duplicates get their
 * `-1`, `-2` suffix from the caller.
 */
export function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

/**
 * A Markdown file's text ready for rendering. A leading YAML front-matter block
 * (`---` on the first line, closed by a later `---` line) becomes a ```yaml
 * fence, so it doesn't read as a rule and a heading. The fence is longer than
 * any backtick run inside the block. Anything else comes back unchanged.
 */
export function markdownForView(content: string): string {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = text.split("\n");
  if (stripCr(lines[0] ?? "") !== "---") return content;
  const close = lines.findIndex((line, i) => i > 0 && stripCr(line) === "---");
  if (close === -1) return content;
  const yaml = lines.slice(1, close).map(stripCr);
  const longest = Math.max(
    0,
    ...yaml.flatMap((line) => line.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(Math.max(3, longest + 1));
  const body = lines.slice(close + 1).join("\n");
  return [`${fence}yaml`, ...yaml, fence, "", body].join("\n");
}
