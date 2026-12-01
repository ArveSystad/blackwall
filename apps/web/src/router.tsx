import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  notFound,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import { Suspense, useEffect, useRef, useState } from "react";
import { ArchiveLaunchesProvider } from "./components/ArchiveLaunchesProvider";
import { ChatPanel } from "./components/ChatPanel";
import { GridLayout, GridWindow } from "./components/GridLayout";
import { Inbox } from "./components/Inbox";
import { NotFound } from "./components/NotFound";
import { SearchPalette } from "./components/SearchPalette";
import { SkylineProvider } from "./components/SkylineProvider";
import { SettingsShutter } from "./components/SettingsShutter";
import { TopBar } from "./components/TopBar";
import { useVoiceActions } from "./components/use-voice-actions";
import { VoiceTaskModal } from "./components/VoiceTaskModal";
import { Home } from "./routes/Home";
import { prefersReducedMotion } from "./reduced-motion";
import { routeTransitionTypes, supportsRouteTransition } from "./route-transition";
import { Settings } from "./settings-chunk";
import { isSettingsSection } from "./settings-sections";
import { isSettingsPath } from "./settings-shutter";
import { useChatHotkey } from "./chat";
import { isDiscoverSearch, validateDiscoverSearch } from "./discover";
import { Discover } from "./discover-chunk";
import { cn } from "./lib/utils";
import { clearModeFocus, peekModeFocus } from "./mode-focus";
import { ModeLayerContext } from "./mode-layer";
import { useSearchHotkey } from "./search-palette";
import { useSystemThemeSync, useThemeHotkey } from "./theme";
import { TopBarSlotContext } from "./topbar-slot";
import { recordWindowOrigin } from "./window-origin";

// Heavier routes load as their own chunks. The wrapped ones get a `loader` that preloads the
// chunk, since the router only preloads a route's own `component` on hover.
const TaskView = lazyRouteComponent(() => import("./routes/TaskView"), "TaskView");
const Backlog = lazyRouteComponent(() => import("./routes/Backlog"), "Backlog");
const CodeView = lazyRouteComponent(() => import("./routes/CodeView"), "CodeView");
const MyPullRequests = lazyRouteComponent(
  () => import("./routes/MyPullRequests"),
  "MyPullRequests",
);

/**
 * The hidden mode layer: no paint (`visibility`), its subtree skipped (`content-visibility`, which
 * also stops descendants that turn themselves visible on hover), and `inert` keeps focus, pointer
 * input and the accessibility tree out. State, DOM and scroll positions stay.
 */
const HIDDEN_LAYER = "invisible [content-visibility:hidden]";

const rootRoute = createRootRoute({
  /** Discover's params over any Work URL; Work's own path and search stay underneath. */
  validateSearch: validateDiscoverSearch,
  component: function Root() {
    // App-wide shortcuts that must work on every route, Settings included.
    useThemeHotkey();
    useSystemThemeSync();
    useChatHotkey();
    useSearchHotkey();
    useVoiceActions();
    const discover = useRouterState({ select: (s) => isDiscoverSearch(s.location.search) });
    // Discover mounts the first time it opens and stays mounted after that.
    const [discoverMounted, setDiscoverMounted] = useState(discover);
    if (discover && !discoverMounted) setDiscoverMounted(true);
    // The TopBar's slot Discover portals its scope into; state, so Discover re-renders once it exists.
    const [scopeSlot, setScopeSlot] = useState<HTMLElement | null>(null);
    const workLayer = useRef<HTMLDivElement>(null);

    // A mode switch link asks for focus in the mode it opens (ModeSwitch.tsx). The switch there
    // takes the request in its own effect, which React runs before this parent one in the same
    // commit; what is left is handled here.
    useEffect(() => {
      const pending = peekModeFocus();
      if (pending === null) return;
      if (pending === "work" && !discover) {
        // Work opened on Settings or Stats, which have no switch: focus the start of the page.
        clearModeFocus();
        workLayer.current?.focus({ preventScroll: true });
      } else if (pending === "work" ? discover : !discover) {
        // The mode changed again before its switch took the request.
        clearModeFocus();
      }
      // "discover" while in Discover: left for the lazily mounting Discover switch.
    }, [discover]);
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="bw-titlebar" aria-hidden />
        <TopBar scopeSlotRef={setScopeSlot} />
        {/* The chat stays open beside every Work page: the shell, Settings and Stats. */}
        <div className="flex min-h-0 flex-1">
          {/*
            Work and Discover are layers in one box, so switching never unmounts either: each comes
            back exactly as it was left. Settings slides down over the outlet as a shutter, under
            the TopBar and beside the chat.
          */}
          <div className="relative min-h-0 min-w-0 flex-1 [view-transition-name:bw-route]">
            <div
              ref={workLayer}
              tabIndex={-1}
              aria-label="Work"
              className={cn("absolute inset-0 outline-none", discover && HIDDEN_LAYER)}
              inert={discover}
            >
              <ModeLayerContext value={!discover}>
                <Outlet />
                <SettingsShutter />
              </ModeLayerContext>
            </div>
            {discoverMounted && (
              <div
                className={cn("absolute inset-0 bg-background", !discover && HIDDEN_LAYER)}
                inert={!discover}
              >
                <ModeLayerContext value={discover}>
                  <TopBarSlotContext value={scopeSlot}>
                    <Suspense fallback={null}>
                      <Discover active={discover} />
                    </Suspense>
                  </TopBarSlotContext>
                </ModeLayerContext>
              </div>
            )}
          </div>
          {/* Hidden in Discover but kept mounted, so it comes back as it was, without sliding. */}
          <div className={discover ? "hidden" : "contents"} inert={discover}>
            <ChatPanel />
          </div>
        </div>
        <SearchPalette />
        <VoiceTaskModal />
      </div>
    );
  },
  notFoundComponent: NotFound,
});

/** Two-pane shell: the inbox on the left, the grid (Home and its windows) on the right. */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "shell",
  component: () => (
    <ArchiveLaunchesProvider>
      <SkylineProvider>
        <div className="flex h-full min-w-0">
          <Inbox />
          <main className="flex h-full min-w-0 flex-1 flex-col bg-background">
            <div className="min-h-0 flex-1">
              <Outlet />
            </div>
          </main>
        </div>
      </SkylineProvider>
    </ArchiveLaunchesProvider>
  ),
});

/** The grid behind Home and every window over it; it stays mounted between them. */
const gridRoute = createRoute({
  getParentRoute: () => shellRoute,
  id: "grid",
  component: GridLayout,
});

/**
 * The window the task, Backlog, Code, review requests, assigned issues, my pull requests and
 * active agents views float in over the grid. New grid screens go here.
 */
const windowRoute = createRoute({
  getParentRoute: () => gridRoute,
  id: "window",
  component: GridWindow,
});

const homeRoute = createRoute({
  getParentRoute: () => gridRoute,
  path: "/",
  component: Home,
});

const taskRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/tasks/$taskId",
  loader: () => TaskView.preload?.(),
  component: function TaskRoute() {
    const { taskId } = taskRoute.useParams();
    // Keyed so switching tasks starts from a fresh view.
    return <TaskView key={taskId} taskId={taskId} />;
  },
});

const backlogRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/repos/$repoId/backlog",
  /** `item`: a backlog item to open in the editor, from the search palette; cleared once read. */
  validateSearch: (search: Record<string, unknown>): { item?: string } =>
    typeof search.item === "string" ? { item: search.item } : {},
  loader: () => Backlog.preload?.(),
  component: function BacklogRoute() {
    const { repoId } = backlogRoute.useParams();
    const { item } = backlogRoute.useSearch();
    return <Backlog key={repoId} repoId={repoId} openItemId={item} />;
  },
});

const codeRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/repos/$repoId/code",
  /** `file`: the repo-relative path of the file on screen. */
  validateSearch: (search: Record<string, unknown>): { file?: string } =>
    typeof search.file === "string" ? { file: search.file } : {},
  loader: () => CodeView.preload?.(),
  component: function CodeRoute() {
    const { repoId } = codeRoute.useParams();
    const { file } = codeRoute.useSearch();
    return <CodeView key={repoId} repoId={repoId} file={file} />;
  },
});

const activeRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/active",
  component: lazyRouteComponent(() => import("./routes/ActiveAgents"), "ActiveAgents"),
});

const reviewsRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/reviews",
  component: lazyRouteComponent(() => import("./routes/ReviewRequests"), "ReviewRequests"),
});

const pullsRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/pulls",
  /** `pr`: the link of the pull request open beside the list. */
  validateSearch: (search: Record<string, unknown>): { pr?: string } =>
    typeof search.pr === "string" ? { pr: search.pr } : {},
  loader: () => MyPullRequests.preload?.(),
  component: function PullsRoute() {
    const { pr } = pullsRoute.useSearch();
    return <MyPullRequests openUrl={pr} />;
  },
});

const issuesRoute = createRoute({
  getParentRoute: () => windowRoute,
  path: "/issues",
  component: lazyRouteComponent(() => import("./routes/AssignedIssues"), "AssignedIssues"),
});

const settingsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  beforeLoad: () => {
    throw redirect({ to: "/settings/$section", params: { section: "connections" } });
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/$section",
  beforeLoad: ({ params }) => {
    if (!isSettingsSection(params.section)) throw notFound();
  },
  loader: () => Settings.preload?.(),
  // The shutter in Root draws Settings over the outlet; the route keeps the URL, the redirect,
  // not found and the chunk preload.
  component: function SettingsRoute() {
    const { section } = settingsRoute.useParams();
    return isSettingsSection(section) ? null : <NotFound />;
  },
});

/** Stats replaces both panes. */
const statsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/stats",
  component: lazyRouteComponent(() => import("./routes/Stats"), "Stats"),
});

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    gridRoute.addChildren([
      homeRoute,
      windowRoute.addChildren([
        taskRoute,
        backlogRoute,
        codeRoute,
        activeRoute,
        reviewsRoute,
        pullsRoute,
        issuesRoute,
      ]),
    ]),
  ]),
  settingsIndexRoute,
  settingsRoute,
  statsRoute,
]);

// Top-level view changes wipe in (route-transition.ts), switching between Work and Discover
// included. Gated on View Transition types: without them the router would run an untyped crossfade
// on every navigation instead. Navigations into or out of Settings skip the wipe: the shutter
// animates those.
export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultViewTransition: supportsRouteTransition()
    ? {
        types: ({ fromLocation, toLocation }) =>
          (fromLocation !== undefined && isSettingsPath(fromLocation.pathname)) ||
          isSettingsPath(toLocation.pathname)
            ? false
            : routeTransitionTypes(
                fromLocation?.pathname,
                toLocation.pathname,
                prefersReducedMotion(),
                {
                  fromDiscover: isDiscoverSearch(fromLocation?.search),
                  toDiscover: isDiscoverSearch(toLocation.search),
                },
              ),
      }
    : false,
});

// Remember where each task entry was opened from, so leaving the window lands there.
router.subscribe("onResolved", ({ fromLocation, toLocation }) => {
  recordWindowOrigin(fromLocation, toLocation);
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
