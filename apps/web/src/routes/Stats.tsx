import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CARD_MARGIN, cardLeft } from "../agent-dots";
import { GridBackdrop } from "../components/GridBackdrop";
import { BackIcon, RepoIcon, WallIcon } from "../components/icons";
import { ORIGINS } from "../components/origins";
import { Button } from "../components/ui/button";
import { Kbd } from "../components/ui/kbd";
import { Select } from "../components/ui/select";
import { useEscapeTo } from "../keyboard";
import { cn } from "../lib/utils";
import { doneTimesQuery, reposQuery, tasksQuery, usageQuery } from "../query";
import {
  ACTIVITY_RANGES,
  activityPeriodLabel,
  activityTickLabel,
  dayLabel,
  repoActivityBuckets,
  shortDayLabel,
  STATS_DAYS,
  TASK_TYPES,
  taskStats,
  usageStats,
  type ActivityBucket,
  type ActivityRangeKey,
  type ActivityUnit,
  type TaskStats,
} from "../stats";
import { formatCost, formatTokens, usageTitle, type UsageTotal } from "../usage";

function Message({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <WallIcon className="size-7 text-faint" />
      <div className="font-medium text-foreground-strong">{title}</div>
      {children && <div className="max-w-80 text-meta text-muted-foreground">{children}</div>}
    </div>
  );
}

function Tile({
  icon,
  label,
  value,
  children,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  children?: ReactNode;
}) {
  return (
    <div className="bw-chamfer flex flex-col gap-1.5 bg-card px-4 py-3 [--bw-chamfer-line:var(--border)]">
      <span className="flex items-center gap-1.5 text-meta text-muted-foreground">
        {icon}
        {label}
      </span>
      <span className="mono text-[28px] leading-[34px] font-semibold text-foreground-strong">
        {value}
      </span>
      {children}
    </div>
  );
}

/** Resolved tasks per local day; each bar grows in once when its day first mounts. */
function PerDayChart({ perDay, now }: { perDay: NonNullable<TaskStats["perDay"]>; now: Date }) {
  const most = Math.max(1, ...perDay.map((d) => d.count));
  return (
    <ol
      aria-label={`Tasks resolved per day, last ${STATS_DAYS} days`}
      className="m-0 flex list-none items-end gap-1.5 p-0"
    >
      {perDay.map((day) => (
        // Keyed by date, so live updates only change the height and a new day animates in.
        <li key={day.date.toISOString()} className="flex min-w-0 flex-1 flex-col items-center">
          <span className="sr-only">{dayLabel(day.date, now, day.count)}</span>
          <div aria-hidden="true" className="flex w-full flex-col items-center gap-1.5">
            <span
              className={cn(
                "mono text-meta",
                day.count > 0 ? "text-foreground-strong" : "text-faint",
              )}
            >
              {day.count}
            </span>
            <div className="flex h-40 w-full items-end">
              <div
                className={cn(
                  "w-full origin-bottom animate-bar-grow",
                  day.count > 0 ? "bg-done shadow-glow-done" : "bg-border-strong",
                )}
                style={{ height: `max(${(day.count / most) * 100}%, 2px)` }}
              />
            </div>
            <span className="mono text-label whitespace-nowrap text-muted-foreground">
              {shortDayLabel(day.date, now)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The activity bars' track height (`h-40`), which the hover card is placed from. */
const ACTIVITY_TRACK_PX = 160;
const ACTIVITY_CARD_WIDTH = 200;

/**
 * Agent steps per day, week or month as plain cyan bars. Hovering or
 * focusing a bar opens a card with its top repos; Escape closes it without
 * leaving Stats. Tick labels are thinned to about eight, plus the last bar.
 */
function ActivityChart({
  activity,
  now,
  rangeLabel,
  repoName,
}: {
  activity: { unit: ActivityUnit; buckets: ActivityBucket[] };
  now: Date;
  rangeLabel: string;
  repoName: (id: string) => string;
}) {
  const { unit, buckets } = activity;
  const most = Math.max(1, ...buckets.map((b) => b.total));
  const every = Math.ceil(buckets.length / 8);
  const windowStart = buckets[0]?.start ?? now;
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const active = dismissed ? null : (hovered ?? focused);
  const cardId = useId();

  const ref = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setChartWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const card = active !== null ? buckets[active] : undefined;
  const cardWidth = Math.min(ACTIVITY_CARD_WIDTH, chartWidth - 2 * CARD_MARGIN);
  const height = (total: number) => Math.max((total / most) * ACTIVITY_TRACK_PX, 2);

  return (
    <div ref={ref} className="relative">
      <ol
        aria-label={`Agent steps per ${unit}, ${rangeLabel}`}
        className={cn(
          "m-0 flex list-none items-end p-0",
          buckets.length > 31 ? "gap-px" : "gap-1.5",
        )}
      >
        {buckets.map((bucket, i) => {
          const period = activityPeriodLabel(bucket, unit, now);
          const top = bucket.top.map((r) => `${repoName(r.repoId)} ${r.count}`).join(", ");
          const showTick = i % every === 0 || i === buckets.length - 1;
          return (
            // Keyed by start, so live updates only change the height and a new bar animates in.
            <li
              key={bucket.start.toISOString()}
              tabIndex={0}
              aria-describedby={active === i ? cardId : undefined}
              className="flex min-w-0 flex-1 flex-col items-center outline-none focus-visible:shadow-ring"
              onPointerEnter={(event) => {
                if (event.pointerType === "touch") return;
                setHovered(i);
                setDismissed(false);
              }}
              onPointerLeave={() => setHovered((h) => (h === i ? null : h))}
              onFocus={() => {
                setFocused(i);
                setDismissed(false);
              }}
              onBlur={() => setFocused((f) => (f === i ? null : f))}
              onKeyDown={(event) => {
                if (event.key === "Escape" && active !== null) {
                  event.preventDefault();
                  setDismissed(true);
                }
              }}
            >
              <span className="sr-only">
                {period}: {bucket.total} steps{top && `; top: ${top}`}
              </span>
              <div aria-hidden="true" className="flex w-full flex-col items-center gap-1.5">
                <div className="flex h-40 w-full items-end">
                  <div
                    className={cn(
                      "w-full origin-bottom animate-bar-grow transition-opacity",
                      bucket.total > 0 ? "bg-cyan" : "bg-border-strong",
                      active !== null && active !== i && "opacity-70",
                    )}
                    style={{ height: height(bucket.total) }}
                  />
                </div>
                <span
                  className={cn(
                    "mono h-4 text-label whitespace-nowrap text-muted-foreground",
                    !showTick && "invisible",
                  )}
                >
                  {showTick ? activityTickLabel(bucket, unit, now, windowStart) : ""}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      {card && active !== null && chartWidth > 0 && (
        <div
          id={cardId}
          role="tooltip"
          style={{
            left: cardLeft(((active + 0.5) / buckets.length) * chartWidth, cardWidth, chartWidth),
            top: ACTIVITY_TRACK_PX - height(card.total) - CARD_MARGIN,
            width: cardWidth,
          }}
          className="pointer-events-none absolute z-30 -translate-y-full drop-shadow-pop"
        >
          {/* The pop sits on the unclipped tooltip: clip-path drops the panel's own shadow. */}
          <div className="bw-chamfer flex flex-col gap-1 bg-popover p-3 text-left">
            <span className="font-medium text-foreground-strong">
              {activityPeriodLabel(card, unit, now)}
            </span>
            <span className="mono text-meta text-muted-foreground">{card.total} agent steps</span>
            {card.top.length > 0 && (
              <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                {card.top.map((r) => (
                  <li key={r.repoId} className="flex items-baseline gap-3 text-meta">
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {repoName(r.repoId)}
                    </span>
                    <span className="mono text-foreground-strong">{r.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Usage rows: a label, then tokens and cost, with the breakdown as the tooltip. */
function UsageList({
  label,
  rows,
}: {
  label: string;
  rows: { key: string; name: string; total: UsageTotal }[];
}) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col gap-1 p-0">
      {rows.map((row) => (
        <li
          key={row.key}
          title={usageTitle(row.total)}
          className="bw-chamfer flex items-baseline gap-3 bg-card px-3 py-1.5 [--bw-chamfer-line:var(--border)]"
        >
          <span className="min-w-0 flex-1 truncate text-meta text-foreground">{row.name}</span>
          <span
            className={cn(
              "mono text-meta",
              row.total.tokens > 0 ? "text-foreground-strong" : "text-faint",
            )}
          >
            {formatTokens(row.total.tokens)} tokens
          </span>
          <span className="mono w-20 text-right text-meta text-muted-foreground">
            {formatCost(row.total)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Stats replaces both panes: how many tasks were resolved, of which types,
 * across how many repos, and per day over the last {@link STATS_DAYS} days;
 * then the tokens and cost the agents used per day and per repo, and the
 * agent steps per repo over a chosen range (30 days by default, not saved).
 */
export function Stats() {
  const navigate = useNavigate();
  const tasks = useQuery(tasksQuery);
  const doneTimes = useQuery(doneTimesQuery);
  const repos = useQuery(reposQuery);
  const usage = useQuery(usageQuery);
  const [range, setRange] = useState<ActivityRangeKey>("30");
  const rangeLabel = ACTIVITY_RANGES.find((r) => r.key === range)!.label;
  // Recounted whenever a live event changes the tasks, done times or usage.
  const { now, stats, used, activity } = useMemo(() => {
    const now = new Date();
    return {
      now,
      stats: tasks.data && taskStats(tasks.data, doneTimes.data, now),
      used: tasks.data && usage.data && usageStats(usage.data, tasks.data, now),
      activity: tasks.data && usage.data && repoActivityBuckets(usage.data, tasks.data, now, range),
    };
  }, [tasks.data, doneTimes.data, usage.data, range]);
  const repoName = (id: string) => repos.data?.find((r) => r.id === id)?.name ?? id;

  useEscapeTo(() => void navigate({ to: "/" }));

  return (
    <div className="relative isolate flex h-full flex-col overflow-hidden">
      <GridBackdrop />
      <div className="relative z-10 w-[352px] shrink-0 px-2.5 pt-3">
        <Button variant="ghost" size="sm" className="mb-2 justify-start" asChild>
          <Link to="/">
            <BackIcon size="sm" />
            Inbox
            <span className="flex-1" />
            <Kbd>Esc</Kbd>
          </Link>
        </Button>
      </div>

      {/* Scrolls on its own, so the backdrop and header stay put. */}
      <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-6 pb-8">
        {/* Kept within the grid mask's faded band (styles.css `.bw-grid`). */}
        <div className="mx-auto flex w-full max-w-[520px] flex-col gap-6">
          <h1 className="m-0 text-title font-semibold text-foreground-strong">Stats</h1>
          {tasks.isPending ? (
            <Message title="Tallying stats…" />
          ) : tasks.isError ? (
            <Message title="Could not load stats">
              {tasks.error.message}{" "}
              <Button variant="ghost" size="sm" onClick={() => void tasks.refetch()}>
                Retry
              </Button>
            </Message>
          ) : (
            stats && (
              <>
                <section aria-label="Tasks resolved" className="flex flex-col gap-1">
                  <span className="label text-muted-foreground">Tasks resolved</span>
                  <span className="mono text-[64px] leading-[72px] font-semibold text-done text-shadow-glow-done">
                    {stats.resolved}
                  </span>
                  {stats.resolved === 0 && (
                    <span className="text-meta text-muted-foreground">
                      Log empty. No tasks resolved yet
                    </span>
                  )}
                </section>

                <section aria-label="By type" className="grid grid-cols-2 gap-3">
                  {TASK_TYPES.map((type) => {
                    const Icon = ORIGINS.find((o) => o.value === type.origin)!.icon;
                    return (
                      <Tile
                        key={type.key}
                        icon={<Icon />}
                        label={type.label}
                        value={stats.byType[type.key]}
                      />
                    );
                  })}
                  <Tile icon={<RepoIcon />} label="Repositories touched" value={stats.repos}>
                    {repos.data && (
                      <span className="text-meta text-muted-foreground">
                        of {repos.data.length} registered
                      </span>
                    )}
                  </Tile>
                </section>

                <section className="flex flex-col gap-3">
                  <h2 className="label m-0 text-muted-foreground">
                    Resolved per day · last {STATS_DAYS} days
                  </h2>
                  {doneTimes.isPending ? (
                    <Message title="Plotting the timeline…" />
                  ) : doneTimes.isError ? (
                    <Message title="Could not load resolve times">
                      {doneTimes.error.message}{" "}
                      <Button variant="ghost" size="sm" onClick={() => void doneTimes.refetch()}>
                        Retry
                      </Button>
                    </Message>
                  ) : (
                    stats.perDay && <PerDayChart perDay={stats.perDay} now={now} />
                  )}
                </section>

                <section className="flex flex-col gap-3">
                  <h2 className="label m-0 text-muted-foreground">
                    Usage per day · last {STATS_DAYS} days
                  </h2>
                  {usage.isPending ? (
                    <Message title="Reading usage meters…" />
                  ) : usage.isError ? (
                    <Message title="Could not load usage">
                      {usage.error.message}{" "}
                      <Button variant="ghost" size="sm" onClick={() => void usage.refetch()}>
                        Retry
                      </Button>
                    </Message>
                  ) : (
                    used && (
                      <UsageList
                        label={`Usage per day, last ${STATS_DAYS} days`}
                        rows={used.perDay.map((day) => ({
                          key: day.date.toISOString(),
                          name: shortDayLabel(day.date, now),
                          total: day.total,
                        }))}
                      />
                    )
                  )}
                </section>

                {used && (
                  <section className="flex flex-col gap-3">
                    <h2 className="label m-0 text-muted-foreground">Usage per repo</h2>
                    {used.perRepo.length === 0 ? (
                      <span className="text-meta text-muted-foreground">
                        Meters at zero. No usage recorded yet
                      </span>
                    ) : (
                      <UsageList
                        label="Usage per repo"
                        rows={used.perRepo.map((repo) => ({
                          key: repo.repoId,
                          name: repoName(repo.repoId),
                          total: repo.total,
                        }))}
                      />
                    )}
                  </section>
                )}

                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="label m-0 text-muted-foreground">
                      Repo activity · {rangeLabel}
                    </h2>
                    <Select
                      aria-label="Activity range"
                      className="w-28"
                      value={range}
                      onChange={(event) => setRange(event.target.value as ActivityRangeKey)}
                    >
                      {ACTIVITY_RANGES.map((r) => (
                        <option key={r.key} value={r.key}>
                          {r.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                  {usage.isPending ? (
                    <Message title="Reading activity logs…" />
                  ) : usage.isError ? (
                    <Message title="Could not load usage">
                      {usage.error.message}{" "}
                      <Button variant="ghost" size="sm" onClick={() => void usage.refetch()}>
                        Retry
                      </Button>
                    </Message>
                  ) : (
                    activity &&
                    (activity.buckets.every((b) => b.total === 0) ? (
                      <span className="text-meta text-muted-foreground">
                        No agent activity in this period
                      </span>
                    ) : (
                      <ActivityChart
                        activity={activity}
                        now={now}
                        rangeLabel={rangeLabel}
                        repoName={repoName}
                      />
                    ))
                  )}
                </section>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
}
