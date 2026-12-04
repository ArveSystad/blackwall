---
name: blackwall-design
description: >
  blackwall's visual design system and UI rules: tokens, color semantics, layout, components,
  keyboard model, dark/light themes. Use for ANY work on apps/web UI — building or changing a
  screen, component, style, color, icon, empty/error state, or theme; porting a mockup from
  docs/design/; reviewing UI code for consistency. Also use when asked "how should X look",
  "add a badge/chip/status", "style this", or when a task in tasks/ touches the web app.
---

# blackwall design

blackwall is a control room at the boundary: agents work freely inside worktrees, nothing leaves
the machine without the user's say-so. The UI is dense, keyboard-first and calm to read, with neon
used only to signal state. Users are senior developers who keep it open beside the IDE.

## Communication style

Follow the `caveman` skill for narration and status updates. Code, UI copy and commit text stay normal prose.

## Sources of truth

1. **Tokens in code.** Once task-008 has landed, the app's token stylesheet is authoritative. Find it
   with `grep -rl -- "--st-needs" apps/web/src`. Until then, use `docs/design/bw.css`.
2. **Mockups:** `docs/design/*.dc.html`, one screen per file (see `docs/design/README.md`). They are
   reference for layout, density, copy and states. Do not port the template runtime (`{{holes}}`,
   `<sc-for>`, `<sc-if>`, `renderVals`); rebuild as React + Tailwind + shadcn/ui (Radix).
3. **Brief:** `docs/design/BRIEF.md` (current product, design and behaviour).

If code and mockup disagree, the code tokens win for values and the mockup wins for intent. Flag the
conflict instead of silently picking one.

## Procedure for any UI change

1. Read the relevant mockup(s) in `docs/design/` and the token file before writing code.
2. Reuse existing components and tokens. Search `apps/web/src/components` first. Add a component only
   when none fits, and build it on a shadcn/Radix primitive.
3. Style only with tokens (Tailwind utilities mapped via `@theme inline`). **No raw hex, rgb or
   arbitrary color values in components.** If a value is missing, add a token to BOTH themes, map it in
   `@theme inline`, and record it in the token table below.
4. Build both themes. Dark is the primary target; light must use the same layout and semantics.
   Dark is always the default. Light is opt-in only, via the theme toggle or `T`, which sets
   `data-theme="light"` on `<html>` (stored per browser in `localStorage`). Never follow the OS
   `prefers-color-scheme`.
5. Cover every state the screen can be in: loading, empty, needs you, running, interrupted, failed, done.
6. Make it work from the keyboard (see Keyboard) with visible focus rings.
7. Check: `pnpm typecheck`, `pnpm lint`, then compare against the mockup in the browser in both themes.

## Color semantics (fixed; never repurpose)

| Meaning | Token | Dark | Light |
|---|---|---|---|
| Machine is working: running, live stream, focus ring | `--cyan` / `--st-running` / `ring` | #2ee6ff | #1d6fe0 |
| **Human is needed** (the loudest state in the app) | `--magenta` / `--st-needs` | #ff3dcf | #c4167c |
| Primary action, selection, active tab | `--primary` | #a77bff | #5a45e0 |
| Interrupted | `--st-interrupted` | #a8a2cc | #6b6b7b |
| Failed / destructive | `--st-failed` | #ff5c78 | #cf2236 |
| Done | `--st-done` | #5cd69a | #1a7f37 |
| New work just assigned (one-shot pill boom only) | `--st-assigned` | #ffe14d | #a37a00 |
| Severity Critical / High / Medium / Low | `--sev-*` | #ff4d5e / #ff8b3d / #f2c14e / #8e9dbc | #cf2236 / #c2530a / #9a6d00 / #5a6880 |
| Diff add / del | `--diff-add-*` / `--diff-del-*` | plain GitHub-style green/red | same |
| Syntax colours (Code view only): keyword / string / number / function / type / attr / comment / meta | `--syntax-*` | #ff8ad8 / #ffe08a / #c3a6ff / #5ce8f0 / #7df0d0 / #b8b0ff / #7a7599 / `--fg-muted` | #b0127a / #8a6200 / #6b46c1 / #0a7685 / #08735f / #4b3fc0 / #8a8a99 / `--fg-muted` |
| Rendered Markdown accents: h1 / h2 / h3 / inline code / rule (h1 underline, fence frame, quote bar, `hr`; list markers use solid h1) | `--md-*` | #c3a6ff / #5ce8f0 / #ff8ad8 / #ffe08a / h1 35% (`color-mix`) | #6b46c1 / #0a7685 / #b0127a / #8a6200 / h1 30% |
| Empty-pane and Stats backdrop lines / glow (decoration only) | `--grid-line` / `--grid-glow` | primary 44% / cyan 24% (`color-mix`) | border-strong 80% / none |
| Stats headline number and chart bars (`shadow-glow-done`, `text-shadow-glow-done`) | `--glow-done` / `--glow-text-done` | `--st-done` ring + 14px glow / 10px text glow | 1px #1a7f37 border + 3px tinted ring / none |

Surfaces in dark run from near-black indigo to dusky violet: `bg-0` page, `bg-1` panes,
`bg-2` cards and inputs, `bg-3` hover and selected, `bg-4` popovers. Body text is muted off-white
(`--fg` #c4c1d9). Never use pure white for text. The repo picker in the context bar is a themed
dropdown on the popover surface (`bg-4`) and marks favourites with a filled primary star.

Rules:
- Neon and glow mark **state**, never decoration. Allowed on focus rings, the needs-you rail, banner
  and CTA, running dots, the grid's running headline, the active tab underline, and the current
  stepper node.
- Syntax colours (`--syntax-*`, `.bw-syntax .hljs-*`) are text colour only, never glow, and are used
  only in the Code view through `DiffView`'s `tokens`. They never reuse the state tokens (`--cyan`,
  `--magenta`, `--st-*`). Add/del rows keep their diff tint under them; comments are italic.
- Markdown accents (`--md-*`) are text and line colour only in rendered Markdown
  (`MarkdownRenderer`), never glow, never state tokens. This is the one sanctioned use of neon-tinted
  colour on long text. Dim Markdown with the `muted` prop, never with a text colour class on the
  host. Inside Markdown, colour children only with variable-driven token utilities so
  `.bw-md-muted` can redirect them (links keep `text-primary` on purpose).
- One deliberate exception: the empty-pane backdrop (`GridBackdrop`, an animated perspective grid) is
  the only decorative use of glow. It is the main pane's resting background whenever no task is
  selected (first-run setup or the active agents). It stays low-opacity, uses primary/cyan only (via
  `--grid-line` / `--grid-glow`), stops its animation under reduced motion, and never appears behind
  a task view, Settings or modals. By default (`fade`) its lines fade to about 18% under a ~520px
  centre column in the centred states: first run, "Nothing on deck. Awaiting orders.", the load error and Stats.
  Behind the agents view (active tasks, plus done tasks until they are archived) the grid runs full
  width (`fade={false}`, `.bw-grid-full`); do not bring the centre fade back there. Switching
  between the two eases via the `--grid-fade` transition. A pointer spotlight (`.bw-grid-spot`)
  follows the pointer and ignores touch. It is a `backdrop-filter` over the lines already drawn,
  so it adds no new glow and is part of this exception, not a breach of the state rule. It is
  weaker under the faded column by design, brightens the lines in dark and slightly darkens them
  in light, with no glow. Implementation note: `.bw-grid-full` must keep its `mask-image`, because
  the mask makes `.bw-grid` the backdrop root, so the spotlight filters only the grid.
- On that backdrop, `GridAgents` draws each active task as a small dot on the floor. These glows mark
  state, so they follow the state rule: cyan with `animate-pulse-running` while an agent runs (one dot
  per running step), magenta with `animate-pulse-needs` when the task needs you, faint and static
  when queued. A dot fires a short cyan laser upward when its task changes stage (`.bw-laser`, hidden
  under reduced motion). A neon sign (`RunningSign`, Geist semibold uppercase, not Chakra Petch) reads "N tasks
  running / M agents active" (M as the sidebar's active agents, no sub-agents). It hangs just left of
  centre above the horizon, tilted in perspective and floating a few pixels; lit in running cyan with
  `--glow-text-cyan` and a glowing frame while tasks run (the pointer brightens it locally), unlit and
  faint at 0. When the centre column fades it dims evenly to `--grid-fade` behind the message, and
  passing ships fly behind it. Each dot is a 24px link to its task, centres are at least 28px apart, and
  needs-you dots stack above running and queued ones; hover or focus shows a card with the task,
  stage and current work. Above the horizon, the repo skyline (`GridSkyline`, laid out by
  `skyline.ts`) stands one dim, see-through tower per registered repo in the repo list's order,
  its height a log scale of the repo's done tasks (archived included). Lit windows show the repo's running tasks in cyan and
  needs-you tasks in magenta (`--st-needs`; no amber), and a favourite's roof carries a small
  blinking beacon in the favourite star's `--primary`. Each task's main dot sends one faint cyan
  tether up to its tower (sub-agent dots none); hovering a dot or tower brightens both, and a
  tower's card shows the repo, "N done", "M running" and "K need you", and clicking opens its
  backlog. The towers sit in their own `Repos` nav landmark, separate from `Active agents`; only the
  tower boxes take pointer events, so blank sky still fires shots. A repo whose project is running
  (Run project) gets a small reactor pylon at its tower's foot (`GridReactors`, `reactor.ts`), in
  the run output chip's tones: a cyan flicker while starting, a green hum with a breathing halo
  while running, a dim fade while stopping, and a one-shot red sputter when the run fails (a clean
  exit just vanishes). Pylons are dimmer than the dots and sit under them, in the `Repos` nav; only
  the pylon takes pointer events. Hover or focus lights its tower and shows a card with the repo,
  the status and the uptime; clicking opens the run's output, which Home owns, so the window
  outlives the pylon and the agents view. "Nothing on deck. Awaiting orders." and Create task show only when nothing is
  active, with View backlog for the selected repo beside it, or "Backlog clear. Nothing queued." when nothing waits there; if the
  tasks or agents cannot load, the pane says so with Retry instead. The home grid also has a
  review-requests pill at the bottom, under the floor: magenta (count and blinking dot) while pull
  requests need the user, muted otherwise; it is a solid popover pill, not a glow. When a pill's count
  rises from zero it booms yellow once (`--st-assigned`), then settles to magenta.
- The Stats screen (`/stats`) is the second sanctioned exception. It may use `GridBackdrop` behind
  its content (the backdrop's parent does not scroll; content scrolls in a sibling and stays within
  the ~520px faded column; Stats keeps the default `fade` and gets the same pointer spotlight), and
  the done-tinted glow (`--glow-done` / `--glow-text-done`, i.e. `shadow-glow-done` and
  `text-shadow-glow-done`) on its headline number and chart bars only. In light these become a ring
  or none, like the other glows. Chart bars grow in once on mount (`animate-bar-grow`); later height
  changes are not animated.
- The wordmark flicker is the third sanctioned exception: decorative motion with no new glow. Every
  30–100s the top-bar wordmark (icon and text) stutters through opacity for 700ms like a failing neon
  tube (`.bw-wordmark-flicker`), then settles. It adds no glow or colour, never plays on first mount
  and is skipped under reduced motion. Only the wordmark may do this. Details in `blackwall-motion`.
- The route wipe is the fourth sanctioned exception: a 150ms left-to-right `clip-path` reveal of the
  page area between the grid (Home and its windows) and Stats. Never into or out of Settings (the shutter animates those), on task → task, switching
  the Backlog repo, search params or data updates. It adds no colour or glow and is skipped under
  reduced motion and in browsers without View Transition types. Details in `blackwall-motion`.
- The Settings shutter scanline is the fifth sanctioned exception. The shutter's bottom edge is a
  2px cyan scanline with glow, only during its 200ms slide, never at rest. Dark only; absent under
  reduced motion and on first load. Only the shutter may do this. Details in `blackwall-motion`.
- The Home grid shot is the sixth sanctioned exception (`GridShots`). Over empty Home space only, the
  cursor is a cyan crosshair (`.bw-shoot`); over content (dots, the headline, pills, buttons) it is
  the normal cursor. Pressing there fires a cyan shot: a star-shaped muzzle flash with glow, a bloom,
  a shock ring, sparks, a fading impact mark, a flare and slight shake of the grid lines and a
  crosshair recoil; holding auto-fires about nine shots a second. Glow is dark only (light uses the
  darker accent with no glow, and the mark is a faint blue scorch ring). Every 15–45s a small
  spaceship crosses the sky above the grid horizon at a random depth (farther is smaller, dimmer,
  slower and lower), its hull in a palette token (`--cyan`, `--magenta`, `--st-done`, `--st-failed`,
  `--sev-high`, `--st-interrupted`) with steady or blinking lights. A shot on it downs it in a big
  yellow (`--st-assigned`) explosion: a core flash, a bloom, a shock ring and a heavy debris spray,
  smaller for farther ships. Ships and explosions glow in dark only and never block clicks. Skipped
  entirely under reduced motion (normal cursor, nothing fires, no ships). Home only. Details in
  `blackwall-motion`.
- Today's stars are the seventh sanctioned exception (`GridStars`). The Home grid's sky above the
  horizon shows one small star per task done today, archived ones included and uncapped; they clear
  at local midnight. Stars are dim and done-tinted, vary a little in size and brightness and twinkle
  slowly; the done tint marks state, the twinkle is decoration. They glow in dark only and keep out
  of the running sign's zone. Each is a 12px link to its task with a tiny card (title and finish
  time); a press elsewhere on the sky still fires shots. A star finished while Home is open fades in
  after the green supernova. Static under reduced motion (no twinkle, no fade-in). Details in
  `blackwall-motion`.
- Never put glow or neon on diffs, transcripts, long text, or table rows.
- Glow is dark only. Light replaces it with a 1px border plus a 3px tinted ring (`--glow-*` handles this).
- Chamfered surfaces (see Density and shape) keep their glow through the `--drop-glow-*` / `--drop-pop`
  tokens, never through `box-shadow`, because `clip-path` drops an element's own shadow. Three
  mechanisms: buttons use the `drop-shadow-glow-*` utility on the unclipped button (the fill is a
  clipped `::before`); dialogs put `drop-shadow-pop` on the unclipped Radix `Content` around the
  clipped panel; `NeedsBanner` uses a `.bw-chamfer-halo` sibling, since its wash is translucent.
- Severity colors never mean status, and status colors never mean severity.
- Anything that needs the user uses magenta: magenta rail and wash on inbox cards, the banner in the
  main view, and the magenta button for the action that resolves it. Only needs-you uses magenta.
  An unpushed default branch counts as needs-you (only the user pushes main): a magenta dot on View
  backlog (`PendingPushDot.tsx`) and a magenta frame line on the Backlog header's Push button.
- Critical and High findings gate the review loop. Always show the lock (gate) icon next to them.
- Primary CTA is violet (`btn-primary`). The CTA that resolves a needs-you state is magenta (`btn-needs`).
  Use at most one of each per view.

## Typography

- **Geist** for the UI; **Geist Mono** for agent output, code, diffs, file paths, branch names,
  commit hashes, issue/PR keys and keyboard hints.
- **Chakra Petch** only for the wordmark and first-run hero. Nowhere else.
- Scale (px size/line height): title 18/24 semibold; heading 15/20 semibold; body 13/20; meta 12/18;
  label 11/16 semibold uppercase with 0.06em letter-spacing; mono 12/19.
- Rendered Markdown is a touch larger: `text-prose` 13.5/21 body, `text-prose-mono` 12.5/20 for inline
  code and fences, and headings in em so they scale with compact hosts: `text-prose-h1` 1.5em,
  `text-prose-h2` 1.3em, `text-prose-h3` 1.15em (line height 1.35); h4–h6 stay at 1em semibold.
  Every new `text-*` size token must also be registered in the `font-size` group in `lib/utils.ts`.
- Do not use Inter, Roboto or Arial.

## Density and shape

- Spacing uses a 4px base. Heights: table row 40, tab 36, button 28 (sm 24), input 30, chip 20.
- Corners (HUD chrome, `.bw-chamfer*` in `styles.css`): every `--radius*` token is 0
  (`styles.css:260-265`), enforced by `corners.test.ts`. Nothing is rounded except true circles
  (`rounded-full`).
  - Rectangles are chamfered: the top-left and bottom-right corners are cut. `.bw-chamfer`,
    `.bw-chamfer-fill` and `.bw-chamfer-box` cut 8px (`--bw-cut`); `.bw-chamfer-pill` cuts 5px for
    pills, chips and tags; `.bw-chamfer-seg` cuts only the group's outer ends. Checkboxes and radios
    are 3px-cut `.bw-chamfer-box` controls.
  - Hosts have no CSS border or radius: the frame line is the `::after`, toned with
    `--bw-chamfer-line`. `.bw-chamfer-box` draws a real border plus diagonals instead, for inputs,
    textareas, selects and self-scrolling blocks.
  - Focus is a 2px cyan frame line (`.bw-chamfer-focus`, `.bw-chamfer-focus-within`,
    `.bw-chamfer-has-focus`; fields via `.bw-chamfer-box:focus`). The exception is
    `btn-primary`/`btn-needs`: their focus line is 2px in their own foreground (`currentColor`:
    `--primary-fg` / `--needs-fg`), never `--fg-strong` or cyan, which fall under 3:1 on the fills.
  - The task header carries `.bw-brackets`, four corner brackets that turn cyan on focus-within.
- Compact rows, little chrome. Use whitespace instead of a border wherever one would do. Never use
  left-border accent cards (the needs-you rail is the one sanctioned exception).

## Layout

- **Top bar:** a global single-row 44px bar (`TopBar.tsx`) over every page. Left: the wordmark, in
  a 352px column that lines up with the inbox. Middle, in Work: the "Repo" picker, View backlog
  (with a magenta dot while main has commits to push), View code, Run project, the repo status line
  and the path. Middle, in Discover: the open exploration's scope (chips and Edit scope on one row,
  portalled into a TopBar slot, `topbar-slot.ts`). Right: the quota chip, Search (`⌘K`), Chat,
  Theme, Stats and Settings. The mode change announcement (`ModeAnnouncer`) lives here, once.
- **Shell:** inbox on the left (~352px), task view on the right. Settings replaces both panes with
  a settings nav, a list and an editor.
- **Grid windows:** Task, Backlog, Code, Review requests, Assigned issues, My pull requests and
  Active agents float in `GridWindow` (inset 16px, chamfered, `bg-background/92`) over the mounted
  grid, which keeps animating around them. Full-width bars and side panels are `bg-sidebar/40`;
  inset cards and rows stay opaque. The rightmost header keeps `pr-14` to clear the close X. Esc
  and the X belong to the window (a task returns to the Backlog or list it came from); views never
  add their own leave-on-Esc, and inner Esc handlers `preventDefault`. New lists and sections
  reachable from the grid go under `windowRoute` and into `GRID_VIEW_KEYS` by default. Settings
  (shutter) and Stats are the exceptions.
- **Stats:** a full page at `/stats`, opened from the top bar's Stats button. Its header has an
  "Inbox" back button with `Esc`. It shows tasks resolved, a tile per task type, repositories
  touched and a per-day bar chart of the last 10 days.
- **Mode switch:** the Work | Discover switch heads the 352px left column in both modes.
  `SidebarColumn` (`ModeSwitch.tsx`) renders the Mode nav, then the column's list landmark as its
  sibling, so the switch sits at the same spot in both. A switch moves focus to the same link in the
  mode that opens, or to the Work layer on Settings/Stats. Its bar shares `view-transition-name:
  bw-mode`, so it snaps instead of wiping. Settings and Stats show no switch.
- **Inbox:** the switch heads the column, above Filter/New task; then the Task inbox landmark,
  grouped Needs you → Running → Recent. Each card shows: origin icon + key (mono), relative
  time, 2-line title, needs-you reason (magenta), repo (mono), 6-pip stage indicator, agent tiles and
  a status badge.
- **Discover:** the same `SidebarColumn` heads the Explorations list with the same switch. The
  exploration header holds the title, the issue chip and Clear / Attach issue / Delete; the scope
  sits in the top bar.
- **Task view:** header (origin link, mode chip, title, repo, branch, agents, stage stepper with
  review round), then the needs-you banner if any, then the task channel, then tabs (Context, Plan,
  Grill, Agent output, Findings, Diff, Artifacts, Checks, Finish; `TAB_LABELS` in `task-view.ts`)
  with counts in mono, then content. There is no input bar: steer agents from the task channel's
  direct send (`⌘⇧↵`).
- **Stages, always in this order:** Inform → Plan review → Implement → Checks → Code review → Finish.
- **Grill:** a structured interview, not chat. Each question card shows the Q-number, a status chip,
  the asking reviewer (agent tile, name, model) and the answer, labelled You or Planner. A question
  that needs you takes a typed answer ("Your answer", Answer with `⌘↵`), which goes back to the
  planner. Approve plan stays disabled while any question is open (`PlanPanel.tsx`), with a hint
  saying why. There is no approve-anyway path.
- **Finish:** the outbound panel ("crosses the wall") lists every outward action as a pre-ticked
  checkbox showing exactly what is sent (branch → remote, PR title/base, comment text). Optional
  actions start unticked. One confirm button states the count, e.g. "Confirm and send 3 actions".
  Nothing outward happens anywhere else in the UI.
- **Chat:** a right-hand panel beside every page (shell, Settings, Stats), toggled by the top bar's
  chat button or `C`. It is always the repo chat of the repo picked in the top bar, task pages
  included, never task-scoped ("No channel. Pick a repo to chat about it." otherwise). Its preferred width is 250–900px (default 380px), remembered per browser with the open
  state; the rendered width re-clamps live so the main area keeps at least 360px beside the 352px
  sidebar. It never overlays the page and never closes itself; below ~960px it stays at 250px and
  the main area shrinks. The left edge is a separator: an 8px hit area over a 1px `border` line that
  turns 2px cyan on hover, while dragging and on keyboard focus (with the focus ring); Left/Right
  step 16px, Home/End jump to the bounds. The panel slides open and closed over 180ms (`.bw-chat`,
  `CHAT_PANEL_MS` in `chat.ts`; change them together); it opens and closes at once under reduced
  motion, or when the page loads with it already open. Only messages appended while the
  panel is open fade in (`animate-fade-in`, 150ms); history never does. States: loading, load
  error with Retry, empty, busy (a cyan activity line with the running pulse; Send is disabled
  except for `/clear`), send error inline. Clear (and a typed `/clear`) clears at once when idle,
  and asks first ("Stop and clear the chat?") only while an answer is running.
- **Task channel:** each task page's own chat, a `bw-chamfer` block on `bg-sidebar` between the
  banner and the tabs (`TaskChatPane.tsx`). Its chamfer line takes the task's status colour at 40%
  (`border-strong` when queued), with no glow; the header repeats the status as a `StatusBadge`.
  The composer (two rows, with the direct send) always shows; only the history folds, capped at
  `min(40vh, 360px)` when open. Folded, it shows the newest reply as one truncated line. Whether the
  history is open is remembered per browser, not per task; it starts folded.
- **Chat column and illustrations:** the chat log scrolls at its pane's full width. A host may set
  `--bw-chat-column` (Discover: 880px; the side panel and task channel leave it unset). Text
  blocks, user bubbles, cards, the busy line and the composer follow it (`.bw-chat-column` /
  `.bw-chat-prose` in `styles.css`); those rules are unlayered on purpose so they beat `m-0`
  utilities. Inline illustrations (`.bw-illustration`) fill the log's width, scale up to 1.5×
  natural size keeping their aspect ratio, and are capped at 70vh. "See full size" sits beside
  Source and opens a dialog that fits the image to the window, as large as it allows with the
  aspect ratio kept, scrolling only when the natural size is larger than the window; Esc or Close
  closes it. Controls appear only once a reply is final, and the image is always an `<img>` with
  a data URL.
- **Search palette:** `⌘K` / `Ctrl K` or the top bar's search button opens a dialog anchored near
  the top (640px). The input keeps focus (combobox) over a listbox grouped Tasks → Backlog → Repos,
  each with a `label` heading; the active row is `bg-muted` with a cyan border. An "All repos" /
  "This repo" `Segmented` sets the scope (the selected repo comes first either way; disabled with
  no repo). Rows: origin icon, title, mono key and repo, status (or an Archived chip), and a faint
  snippet line when the match is outside the title. ↑/↓ (and Ctrl N/P) wrap, ↵ opens, Esc closes.
- **Modals** (new task, missing token): over a dimmed shell, Esc closes, ⌘↵ / ↵ submits. Never display
  tokens; show configured or missing status only.

## Components (canonical names; keep them)

`StatusBadge`, `SeverityChip`, `StagePips`, `StageStepper`, `AgentTile` (CC/CP placeholders until
real CLI marks are added), `TaskCard`, `NeedsBanner`, `FindingRow` (expandable: why + suggested-fix
diff + Force fix / Force ignore), `DiffView`, `ToolCall` (collapsible: verb + mono target + result),
`Kbd`, `Segmented`, `OutboundAction`, `ChatPanel` (with its action cards: a summary label such as
"Request changes · planner", the task title linked to the task with its status pill, the gate
reason, and the full message or a clamped description with Show more), `ChatToggle`, `SearchPalette`. Mockup class
names map 1:1 (`.status`, `.sev`, `.pips`, `.stepper`, `.agent`, `.tcard`, `.needs-banner`,
`.frow`, `.dl`, `.tool`, `.kbd`, `.seg`).

Chat card buttons are `size="sm"` and say Apply (Done once applied). `create-task` and
`resume-task` use `default`, `stop-task` uses `destructive-ghost`, and only the first available
`message-task` card of the newest reply uses `needs`; the rest use `default`. Send is the chat's
only `primary` button.

## Keyboard

J/K move · Enter open · G N next needs-you · N new task · / filter inbox · ⌘K / Ctrl K search palette · ⌘↵ confirm/send · F force fix ·
I force ignore · O open in editor · A approve plan · R request changes (focuses the task channel) / resume (interrupted) · M message task (task view) ·
P pause · T toggle theme · C toggle chat · Esc close · ? shortcut sheet. Show `Kbd` hints next to the actions they trigger. Never
bind a plain-key global shortcut while focus is in a text field; ⌘/Ctrl shortcuts (⌘S, ⌘K) may fire there.

## Copy

- Short and direct, written for developers. Say what happened and what the user can do next.
- No exclamation marks or emoji, and nothing cute in error messages.
- Name things exactly: "Push `feature/x` to github.com/acme/web", not "Sync changes".
- Tab title: `(N) blackwall`, where N is the needs-you count, or plain `blackwall` when zero.
- Control-room voice:
  - Pattern: a short operator status, then the plain fact or next step. A loading line is a
    present-tense verb, then the named object, then "…".
  - Examples: "Nothing on deck. Awaiting orders.", "Pulling the task list…", "Clean sweep. No
    findings.", "Wall secure. Nothing leaves.", "Restore complete. Imported the export from …".
  - Applies to empty states, loading lines, success confirmations, and the subtitle and body lines
    of empty panes.
  - Never applies (keep these plain and exact): errors and load failures, destructive
    confirmations, Finish outbound descriptions and action text, button pending labels, status
    chips, and count-pill labels (they are also accessible names).
  - Rules: sentence case, short, no emoji, no exclamation marks. Every line names what is loading,
    missing or done, and a metaphor never replaces the object ("Tapping the output stream…", not
    "Tapping the stream…"). Keep a second sentence that tells the user what happens next, and keep
    the facts in success lines (dates, paths).

## Accessibility

- Use real `<button>`, `<a>` and `<input>` + `<label>` elements. Icon-only buttons need an `aria-label`.
  Icon-only header buttons and links also carry a native `title` as a hover tooltip.
- Contrast: 4.5:1 for text. `--fg-faint` is for non-essential text only.
- States must never rely on color alone: pair each with an icon, a label or an animation
  (running pulse, needs-you blink).
- Respect `prefers-reduced-motion`: stop the pulse, blink, caret and stream-sweep animations.

## Changing the design itself

New screens or a visual change of direction start in the Claude Design canvas, then are re-exported
to `docs/design/`. When a design decision changes, update this skill in the same commit so it never
contradicts the code.
