import type { Exploration } from "@blackwall/shared";

/**
 * Discover, the second top-level mode beside Work. It is a root search param, not a path, so the
 * Work route underneath stays matched and mounted: `<work path>?mode=discover&exploration=<id>`.
 * Both modes keep their state while the other shows (router.tsx).
 */

/** The root search params Discover adds to any Work URL. */
export interface DiscoverSearch {
  mode?: "discover";
  /** The open exploration; absent on the start state. */
  exploration?: string;
}

/** The root route's `validateSearch`: keeps only valid Discover params. */
export function validateDiscoverSearch(search: Record<string, unknown>): DiscoverSearch {
  if (search.mode !== "discover") return {};
  return typeof search.exploration === "string" && search.exploration !== ""
    ? { mode: "discover", exploration: search.exploration }
    : { mode: "discover" };
}

/** True when the search shows Discover. */
export function isDiscoverSearch(search: unknown): boolean {
  return (
    typeof search === "object" &&
    search !== null &&
    (search as Record<string, unknown>).mode === "discover"
  );
}

/** The open exploration in a Discover search; undefined in Work and on the start state. */
export function explorationOfSearch(search: unknown): string | undefined {
  if (!isDiscoverSearch(search)) return undefined;
  const id = (search as Record<string, unknown>).exploration;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** Work's search: the same, without Discover's params. */
export function workSearch<S extends object>(search: S): Omit<S, "mode" | "exploration"> {
  const rest: Record<string, unknown> = { ...(search as Record<string, unknown>) };
  delete rest.mode;
  delete rest.exploration;
  return rest as Omit<S, "mode" | "exploration">;
}

/** Discover's search over the current Work search, opening `exploration` when given. */
export function discoverSearch<S extends object>(
  search: S,
  exploration: string | undefined,
): Omit<S, "mode" | "exploration"> & DiscoverSearch {
  return {
    ...workSearch(search),
    mode: "discover",
    ...(exploration !== undefined ? { exploration } : {}),
  };
}

/**
 * A Work navigation's search while Discover shows over it: `next` with `prev`'s Discover params
 * put back, so a background navigation in the hidden Work layer never leaves Discover.
 */
export function keepModeSearch<S extends object>(prev: object, next: S): S & DiscoverSearch {
  const clean = workSearch(next) as S;
  if (!isDiscoverSearch(prev)) return clean;
  const exploration = explorationOfSearch(prev);
  return { ...clean, mode: "discover", ...(exploration !== undefined ? { exploration } : {}) };
}

/** The exploration Discover last showed in this page load; in memory only. */
let lastExploration: string | undefined;

/** Where switching to Discover lands: the exploration it last showed, if any. */
export function getLastExploration(): string | undefined {
  return lastExploration;
}

/** Records the exploration Discover shows; undefined for the start state. */
export function setLastExploration(id: string | undefined): void {
  lastExploration = id;
}

/** The scope repos still registered, in pick order: the first is home. */
export function liveScopeRepos<R extends { id: string }>(
  repoIds: readonly string[],
  repos: readonly R[] | undefined,
): R[] {
  if (!repos) return [];
  return repoIds.flatMap((id) => {
    const repo = repos.find((r) => r.id === id);
    return repo ? [repo] : [];
  });
}

/** The home repo: the first scope repo still registered. */
export function homeRepoOf<R extends { id: string }>(
  repoIds: readonly string[],
  repos: readonly R[] | undefined,
): R | undefined {
  return liveScopeRepos(repoIds, repos)[0];
}

/** The start state's scope: the repo selected in Work when it is usable, else none. */
export function defaultStartScope(
  selectedRepoId: string | null,
  repos: readonly { id: string; exists: boolean }[] | undefined,
): string[] {
  if (selectedRepoId === null) return [];
  return repos?.some((r) => r.id === selectedRepoId && r.exists) ? [selectedRepoId] : [];
}

/** Why a scope repo cannot be unticked; null when it can. */
export const LAST_REPO_REASON = "An exploration needs at least one repo";

/** The locked reason of a repo in the scope picker: the last ticked one stays. */
export function lockedScopeReason(scope: readonly string[], repoId: string): string | null {
  return scope.length === 1 && scope[0] === repoId ? LAST_REPO_REASON : null;
}

/** What the Discover switch signals: a pulsing dot while answering, else a dot for unseen replies. */
export type DiscoverAttention = { kind: "working" | "unread"; count: number } | null;

/**
 * The Discover switch's dot. Any exploration answering wins (`working`); else replies not looked
 * at yet (`unread`), except the exploration open in an active Discover, which the user is
 * looking at.
 */
export function discoverAttention(
  explorations: readonly Pick<Exploration, "id" | "busy" | "unread">[] | undefined,
  openId: string | undefined,
  discoverActive: boolean,
): DiscoverAttention {
  const list = explorations ?? [];
  const working = list.filter((e) => e.busy).length;
  if (working > 0) return { kind: "working", count: working };
  const unread = list.filter((e) => e.unread && !(discoverActive && e.id === openId)).length;
  return unread > 0 ? { kind: "unread", count: unread } : null;
}

/** One exploration row's dot: `working` while answering, `unread` for an unseen reply, or none. */
export function explorationDot(
  exploration: Pick<Exploration, "busy" | "unread">,
  isOpenAndActive: boolean,
): "working" | "unread" | null {
  if (exploration.busy) return "working";
  return exploration.unread && !isOpenAndActive ? "unread" : null;
}

/** The sr-only words after "Discover" in the mode switch. */
export function discoverAttentionLabel(attention: DiscoverAttention): string {
  if (attention === null) return "";
  if (attention.kind === "working") return ", answering";
  return attention.count === 1 ? ", 1 new reply" : `, ${attention.count} new replies`;
}

/** Where the start state's composer focus goes: the start state, or an exploration by id. */
export const NEW_EXPLORATION = "new";

let focusRequest: string | null = null;
const focusListeners = new Set<() => void>();

/**
 * Asks the composer of `target` (an exploration id, or {@link NEW_EXPLORATION}) to take focus
 * once it shows: after a first send, New exploration and Delete. Row clicks and mode switches
 * never move focus.
 */
export function requestComposerFocus(target: string): void {
  focusRequest = target;
  for (const listener of focusListeners) listener();
}

/** True once for a pending request aimed at `target`, which it clears. */
export function takeComposerFocusRequest(target: string): boolean {
  if (focusRequest !== target) return false;
  focusRequest = null;
  return true;
}

/** Calls `listener` on every focus request; returns the unsubscribe. */
export function onComposerFocusRequest(listener: () => void): () => void {
  focusListeners.add(listener);
  return () => focusListeners.delete(listener);
}
