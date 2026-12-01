import type { OriginKind, StepUsage, Task, TaskDoneTime } from "@blackwall/shared";
import { sumUsage, type UsageTotal } from "./usage";

/** How many days the per-day chart covers, ending today. */
export const STATS_DAYS = 10;

/** The task types the stats count, with the labels the New task modal uses. */
export const TASK_TYPES = [
  { key: "jira", label: "Jira issue", origin: "jira-issue" },
  { key: "pr-work", label: "Work on PR", origin: "github-pr" },
  { key: "pr-review", label: "Review PR", origin: "github-pr" },
  { key: "issue", label: "GitHub issue", origin: "github-issue" },
  { key: "free-text", label: "Blackwall", origin: "free-text" },
] as const satisfies readonly { key: string; label: string; origin: OriginKind }[];

export type TaskTypeKey = (typeof TASK_TYPES)[number]["key"];

/** A task's type: its origin, with PR tasks split by mode. */
export function taskType(task: Pick<Task, "origin" | "mode">): TaskTypeKey {
  switch (task.origin.kind) {
    case "jira-issue":
      return "jira";
    case "github-pr":
      return task.mode === "review" ? "pr-review" : "pr-work";
    case "github-issue":
      return "issue";
    case "free-text":
      return "free-text";
  }
}

export interface TaskStats {
  /** Done tasks, archived ones included. */
  resolved: number;
  byType: Record<TaskTypeKey, number>;
  /** Distinct repos with at least one task, whatever its status. */
  repos: number;
  /** Resolved tasks per local day, oldest first, ending today; null until the done times load. */
  perDay: { date: Date; count: number }[] | null;
}

/** Local midnight of the given time's calendar day. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Local midnight of the Monday that starts the given time's week (en-GB weeks). */
export function startOfWeek(date: Date): Date {
  const offset = (date.getDay() + 6) % 7;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
}

/** Local midnight of the first day of the given time's month. */
export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/**
 * Counts resolved tasks overall, per type and per local day. A done task's
 * day is its delivery run's finish time; a done task missing from the loaded
 * done times (older data) falls back to its `updatedAt`.
 */
export function taskStats(
  tasks: readonly Task[],
  doneTimes: readonly TaskDoneTime[] | undefined,
  now: Date,
  days = STATS_DAYS,
): TaskStats {
  const done = tasks.filter((t) => t.status === "done");
  const byType = Object.fromEntries(TASK_TYPES.map((t) => [t.key, 0])) as Record<
    TaskTypeKey,
    number
  >;
  for (const task of done) byType[taskType(task)] += 1;

  return {
    resolved: done.length,
    byType,
    repos: new Set(tasks.map((t) => t.repoId)).size,
    perDay: doneTimes ? perDay(done, doneTimes, now, days) : null,
  };
}

function perDay(
  done: readonly Task[],
  doneTimes: readonly TaskDoneTime[],
  now: Date,
  days: number,
): { date: Date; count: number }[] {
  // Stepping the calendar date (not adding 24h) keeps days whole across DST.
  const today = startOfDay(now);
  const buckets = Array.from({ length: days }, (_, i) => ({
    date: new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1 - i)),
    count: 0,
  }));
  const index = new Map(buckets.map((b, i) => [b.date.getTime(), i]));
  const doneAt = new Map(doneTimes.map((d) => [d.taskId, d.doneAt]));
  for (const task of done) {
    const at = doneAt.get(task.id) ?? task.updatedAt;
    const i = index.get(startOfDay(at).getTime());
    if (i !== undefined) buckets[i]!.count += 1;
  }
  return buckets;
}

export interface UsageStats {
  /** Usage per local day, oldest first, ending today. */
  perDay: { date: Date; total: UsageTotal }[];
  /** Usage per repo over all time, most tokens first. */
  perRepo: { repoId: string; total: UsageTotal }[];
}

/**
 * Adds up agent step usage per local day (by when the step started) and per
 * repo (through the step's task; steps of tasks not loaded are left out).
 */
export function usageStats(
  rows: readonly StepUsage[],
  tasks: readonly Task[],
  now: Date,
  days = STATS_DAYS,
): UsageStats {
  const today = startOfDay(now);
  const dayRows = Array.from({ length: days }, (_, i) => ({
    date: new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1 - i)),
    rows: [] as StepUsage[],
  }));
  const index = new Map(dayRows.map((d, i) => [d.date.getTime(), i]));
  const repoOf = new Map(tasks.map((t) => [t.id, t.repoId]));
  const repoRows = new Map<string, StepUsage[]>();
  for (const row of rows) {
    const i = index.get(startOfDay(row.at).getTime());
    if (i !== undefined) dayRows[i]!.rows.push(row);
    const repoId = repoOf.get(row.taskId);
    if (repoId === undefined) continue;
    const list = repoRows.get(repoId);
    if (list) list.push(row);
    else repoRows.set(repoId, [row]);
  }
  return {
    perDay: dayRows.map((d) => ({ date: d.date, total: sumUsage(d.rows) })),
    perRepo: [...repoRows]
      .map(([repoId, list]) => ({ repoId, total: sumUsage(list) }))
      .sort((a, b) => b.total.tokens - a.total.tokens),
  };
}

/** The repo activity chart's ranges, with the calendar unit each bar covers. */
export const ACTIVITY_RANGES = [
  { key: "30", label: "30 days", days: 30, unit: "day" },
  { key: "90", label: "90 days", days: 90, unit: "week" },
  { key: "365", label: "365 days", days: 365, unit: "month" },
  { key: "all", label: "Forever", days: null, unit: "month" },
] as const satisfies readonly {
  key: string;
  label: string;
  days: number | null;
  unit: ActivityUnit;
}[];

export type ActivityRangeKey = (typeof ACTIVITY_RANGES)[number]["key"];
export type ActivityUnit = "day" | "week" | "month";

/** How many repos an activity bar lists. */
export const ACTIVITY_TOP = 5;

export interface ActivityBucket {
  /** Local start of the bucket; the first one is clipped to the window start. */
  start: Date;
  /** Local start of the next bucket (exclusive). */
  end: Date;
  /** Agent steps in every repo, not only the top ones. */
  total: number;
  /** The repos with the most steps, most first, ties by repo id. */
  top: { repoId: string; count: number }[];
}

function unitStart(date: Date, unit: ActivityUnit): Date {
  return unit === "day"
    ? startOfDay(date)
    : unit === "week"
      ? startOfWeek(date)
      : startOfMonth(date);
}

/** The start of the unit after the one `date` falls in; steps calendar fields, so DST can't skew it. */
function nextUnitStart(date: Date, unit: ActivityUnit): Date {
  const start = unitStart(date, unit);
  const [y, m, d] = [start.getFullYear(), start.getMonth(), start.getDate()];
  return unit === "day"
    ? new Date(y, m, d + 1)
    : unit === "week"
      ? new Date(y, m, d + 7)
      : new Date(y, m + 1, 1);
}

/**
 * Agent steps per repo over time: one bucket per calendar day, week (from
 * Monday) or month of the range, zero-filled, oldest first, the last one
 * holding today. A step counts by when it started, in its task's repo;
 * steps of tasks not loaded and steps before the window are left out.
 * "Forever" starts at the month of the earliest counted step.
 */
export function repoActivityBuckets(
  rows: readonly StepUsage[],
  tasks: readonly Task[],
  now: Date,
  rangeKey: ActivityRangeKey,
): { unit: ActivityUnit; buckets: ActivityBucket[] } {
  const range = ACTIVITY_RANGES.find((r) => r.key === rangeKey) ?? ACTIVITY_RANGES[0];
  const { unit } = range;
  const today = startOfDay(now);
  const repoOf = new Map(tasks.map((t) => [t.id, t.repoId]));
  const counted = rows.flatMap((row) => {
    const repoId = repoOf.get(row.taskId);
    return repoId === undefined ? [] : [{ repoId, at: row.at }];
  });

  let windowStart: Date;
  if (range.days === null) {
    const earliest = counted.reduce<Date | null>(
      (min, r) => (min === null || r.at < min ? r.at : min),
      null,
    );
    windowStart = earliest && earliest < today ? startOfMonth(earliest) : today;
  } else {
    windowStart = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - (range.days - 1),
    );
  }

  const spans: { start: Date; end: Date; counts: Map<string, number> }[] = [];
  for (let start = windowStart; start <= today;) {
    const end = nextUnitStart(start, unit);
    spans.push({ start, end, counts: new Map() });
    start = end;
  }
  const index = new Map(spans.map((s, i) => [s.start.getTime(), i]));
  for (const { repoId, at } of counted) {
    if (at < windowStart) continue;
    const start = unitStart(at, unit);
    const i = index.get((start < windowStart ? windowStart : start).getTime());
    if (i === undefined) continue;
    const counts = spans[i]!.counts;
    counts.set(repoId, (counts.get(repoId) ?? 0) + 1);
  }

  return {
    unit,
    buckets: spans.map(({ start, end, counts }) => {
      const all = [...counts]
        .map(([repoId, count]) => ({ repoId, count }))
        .sort((a, b) => b.count - a.count || a.repoId.localeCompare(b.repoId));
      return {
        start,
        end,
        total: all.reduce((sum, r) => sum + r.count, 0),
        top: all.slice(0, ACTIVITY_TOP),
      };
    }),
  };
}

function shortMonth(date: Date): string {
  return date.toLocaleDateString("en-GB", { month: "short" });
}

/** The activity card's heading: "Today", "Thu 8 Oct", "Week of 5 Oct" or "Oct 2026". */
export function activityPeriodLabel(
  bucket: Pick<ActivityBucket, "start">,
  unit: ActivityUnit,
  now: Date,
): string {
  const { start } = bucket;
  switch (unit) {
    case "day":
      return isSameDay(start, now)
        ? "Today"
        : start
            .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
            .replace(",", "");
    case "week":
      return `Week of ${start.getDate()} ${shortMonth(start)}`;
    case "month":
      return `${shortMonth(start)} ${start.getFullYear()}`;
  }
}

/**
 * The short label under an activity bar: "Today" or "Thu 8" for days,
 * "5 Oct" for weeks, "Oct" for months ("Oct 26" when the window starts in
 * an earlier year than `now`).
 */
export function activityTickLabel(
  bucket: Pick<ActivityBucket, "start">,
  unit: ActivityUnit,
  now: Date,
  windowStart: Date = bucket.start,
): string {
  const { start } = bucket;
  switch (unit) {
    case "day":
      return shortDayLabel(start, now);
    case "week":
      return `${start.getDate()} ${shortMonth(start)}`;
    case "month":
      return windowStart.getFullYear() === now.getFullYear()
        ? shortMonth(start)
        : `${shortMonth(start)} ${String(start.getFullYear()).slice(-2)}`;
  }
}

function isSameDay(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() === startOfDay(b).getTime();
}

/** The chart's screen reader text for one day: "Today: 3 resolved", "Thu 8 Oct: 0 resolved". */
export function dayLabel(date: Date, now: Date, count: number): string {
  const day = isSameDay(date, now)
    ? "Today"
    : date
        .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
        .replace(",", "");
  return `${day}: ${count} resolved`;
}

/** The chart's visible day label under a bar: "Today" or "Thu 8". */
export function shortDayLabel(date: Date, now: Date): string {
  if (isSameDay(date, now)) return "Today";
  return date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric" }).replace(",", "");
}
