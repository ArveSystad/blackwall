import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  discoverAttention,
  discoverAttentionLabel,
  discoverSearch,
  explorationOfSearch,
  getLastExploration,
  isDiscoverSearch,
  workSearch,
} from "../discover";
import { needsYouCount } from "../inbox";
import { cn } from "../lib/utils";
import { requestModeFocus, takeModeFocus, type Mode } from "../mode-focus";
import { useModeLayerActive } from "../mode-layer";
import { explorationsQuery, tasksQuery } from "../query";

const ITEM =
  "bw-chamfer bw-chamfer-seg bw-chamfer-focus inline-flex h-8 flex-1 items-center justify-center gap-2 px-3 text-body font-semibold text-muted-foreground no-underline [--bw-chamfer-line:transparent] [--bw-cut:8px] hover:no-underline hover:text-foreground focus-visible:outline-none aria-[current=page]:bg-primary/15 aria-[current=page]:text-foreground-strong aria-[current=page]:[--bw-chamfer-line:var(--primary)]";

/** The pink needs-you dot, as task status badges blink it. */
const NEEDS_DOT = "size-1.5 flex-none rounded-full bg-needs animate-blink-needs";
/** The running pulse, as running tasks show it. */
const WORKING_DOT = "size-1.5 flex-none rounded-full bg-running animate-pulse-running";

/**
 * The Work | Discover switch heading each mode's left column ({@link SidebarColumn}). Both links
 * keep the Work path underneath, so each mode comes back exactly as it was left, and Back steps
 * between them. Work shows a pink dot when tasks need the user; Discover a pulsing dot while an
 * exploration answers, else a pink dot for a reply not looked at yet. Each layer has its own
 * switch; the hidden one is inert. The mode change is announced once, by {@link ModeAnnouncer} in
 * the TopBar.
 */
export function ModeSwitch() {
  const search = useRouterState({ select: (s) => s.location.search });
  const discover = isDiscoverSearch(search);
  const active = useModeLayerActive();
  const tasks = useQuery(tasksQuery);
  const explorations = useQuery(explorationsQuery);
  const needs = needsYouCount(tasks.data ?? []);
  const attention = discoverAttention(explorations.data, explorationOfSearch(search), discover);
  const workLink = useRef<HTMLAnchorElement>(null);
  const discoverLink = useRef<HTMLAnchorElement>(null);

  // Runs after the commit that lifts `inert` from this layer, and on Discover's first mount.
  useEffect(() => {
    if (!active) return;
    const target: Mode = discover ? "discover" : "work";
    if (takeModeFocus(target)) {
      (target === "discover" ? discoverLink : workLink).current?.focus({ preventScroll: true });
    }
  }, [active, discover]);

  return (
    <nav
      aria-label="Mode"
      className="bw-chamfer flex w-full gap-1 bg-muted p-1 [--bw-chamfer-line:var(--border-strong)]"
    >
      {/* Exact: otherwise TanStack marks Work active in Discover (its search is a partial match)
          and overrides the aria-current set here. */}
      <Link
        ref={workLink}
        to="."
        search={(prev: object) => workSearch(prev)}
        activeOptions={{ exact: true }}
        aria-current={discover ? undefined : "page"}
        className={ITEM}
        onClick={() => {
          if (discover) requestModeFocus("work");
        }}
      >
        Work
        {needs > 0 && (
          <>
            <span aria-hidden="true" className={NEEDS_DOT} />
            <span className="sr-only">, {needs} need you</span>
          </>
        )}
      </Link>
      <Link
        ref={discoverLink}
        to="."
        search={(prev: object) => discoverSearch(prev, getLastExploration())}
        activeOptions={{ exact: true }}
        aria-current={discover ? "page" : undefined}
        className={ITEM}
        onClick={() => {
          if (!discover) requestModeFocus("discover");
        }}
      >
        Discover
        {attention && (
          <>
            <span
              aria-hidden="true"
              className={cn(attention.kind === "working" ? WORKING_DOT : NEEDS_DOT)}
            />
            <span className="sr-only">{discoverAttentionLabel(attention)}</span>
          </>
        )}
      </Link>
    </nav>
  );
}

/** A polite live region naming the mode after each switch, never on the first load. */
export function ModeAnnouncer() {
  const discover = useRouterState({ select: (s) => isDiscoverSearch(s.location.search) });
  const [seen, setSeen] = useState(discover);
  const [announcement, setAnnouncement] = useState("");
  if (seen !== discover) {
    setSeen(discover);
    setAnnouncement(discover ? "Discover" : "Work");
  }
  return (
    <span aria-live="polite" className="sr-only">
      {announcement}
    </span>
  );
}

/**
 * The switch in its bar at the head of a column. Both layers' bars share `bw-mode`, so the switch
 * snaps instead of wiping on a mode change; only the visible layer's bar is captured, since the
 * hidden one is `content-visibility: hidden`, so the name is never doubled.
 */
export function ModeSwitchBar() {
  return (
    <div className="border-b border-border px-3.5 py-2.5 [view-transition-name:bw-mode]">
      <ModeSwitch />
    </div>
  );
}

/**
 * The fixed 352px left column of Work's shell and of Discover: the mode switch first, then the
 * column's list landmark as its sibling, so both modes place the switch and their landmarks alike.
 * The child should be `flex min-h-0 flex-1 flex-col` to fill and scroll.
 */
export function SidebarColumn({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-full w-[352px] min-w-0 shrink-0 flex-col border-r border-border bg-sidebar",
        className,
      )}
    >
      <ModeSwitchBar />
      {children}
    </div>
  );
}
