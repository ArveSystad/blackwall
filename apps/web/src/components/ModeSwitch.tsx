import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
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
import { explorationsQuery, tasksQuery } from "../query";

const ITEM =
  "bw-chamfer bw-chamfer-seg bw-chamfer-focus inline-flex h-[26px] items-center gap-1.5 px-2.5 text-meta font-medium text-muted-foreground no-underline [--bw-chamfer-line:transparent] [--bw-cut:7px] hover:no-underline hover:text-foreground focus-visible:outline-none aria-[current=page]:bg-seg-on aria-[current=page]:text-foreground-strong aria-[current=page]:[--bw-chamfer-line:var(--seg-on-ring)]";

/** The pink needs-you dot, as task status badges blink it. */
const NEEDS_DOT = "size-1.5 flex-none rounded-full bg-needs animate-blink-needs";
/** The running pulse, as running tasks show it. */
const WORKING_DOT = "size-1.5 flex-none rounded-full bg-running animate-pulse-running";

/**
 * The Work | Discover switch beside the wordmark. Both links keep the Work path underneath, so
 * each mode comes back exactly as it was left, and Back steps between them. Work shows a pink dot
 * when tasks need the user; Discover a pulsing dot while an exploration answers, else a pink dot
 * for a reply not looked at yet. A polite live region names the mode after each switch.
 */
export function ModeSwitch() {
  const search = useRouterState({ select: (s) => s.location.search });
  const discover = isDiscoverSearch(search);
  const tasks = useQuery(tasksQuery);
  const explorations = useQuery(explorationsQuery);
  const needs = needsYouCount(tasks.data ?? []);
  const attention = discoverAttention(explorations.data, explorationOfSearch(search), discover);

  // Announce a mode change, never the first load.
  const [seen, setSeen] = useState(discover);
  const [announcement, setAnnouncement] = useState("");
  if (seen !== discover) {
    setSeen(discover);
    setAnnouncement(discover ? "Discover" : "Work");
  }

  return (
    <nav
      aria-label="Mode"
      className="bw-chamfer inline-flex shrink-0 gap-0.5 bg-muted p-0.5 [--bw-chamfer-line:var(--border)]"
    >
      <Link
        to="."
        search={(prev: object) => workSearch(prev)}
        aria-current={discover ? undefined : "page"}
        className={ITEM}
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
        to="."
        search={(prev: object) => discoverSearch(prev, getLastExploration())}
        aria-current={discover ? "page" : undefined}
        className={ITEM}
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
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </nav>
  );
}
