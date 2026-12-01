import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activityPeriodLabel,
  activityTickLabel,
  dayLabel,
  repoActivityBuckets,
  shortDayLabel,
  STATS_DAYS,
  taskStats,
  taskType,
  usageStats,
} from "./stats";
import { makeTask } from "./test-fixtures";

const pr = {
  kind: "github-pr" as const,
  url: "https://github.com/acme/app/pull/1",
  owner: "acme",
  repo: "app",
  number: 1,
  connectionId: null,
};
const jira = { kind: "jira-issue" as const, key: "ABC-1", connectionId: null };
const issue = {
  kind: "github-issue" as const,
  url: "https://github.com/acme/app/issues/2",
  owner: "acme",
  repo: "app",
  number: 2,
  connectionId: null,
};

// Local times, so the assertions hold in any timezone.
const now = new Date(2026, 9, 9, 15, 0);

describe("taskType", () => {
  it("maps origins to types, splitting PR tasks by mode", () => {
    expect(taskType(makeTask({ origin: jira }))).toBe("jira");
    expect(taskType(makeTask({ origin: pr, mode: "work" }))).toBe("pr-work");
    expect(taskType(makeTask({ origin: pr, mode: "review" }))).toBe("pr-review");
    expect(taskType(makeTask({ origin: issue }))).toBe("issue");
    expect(taskType(makeTask())).toBe("free-text");
  });
});

describe("taskStats", () => {
  it("counts done tasks, archived ones included, per type", () => {
    const tasks = [
      makeTask({ status: "done", origin: jira }),
      makeTask({ status: "done", origin: pr, mode: "review" }),
      makeTask({ status: "done", archivedAt: new Date(2026, 9, 9) }),
      makeTask({ status: "done", origin: issue }),
      makeTask({ status: "running", origin: pr, mode: "work", repoId: "r2" }),
      makeTask({ status: "failed", repoId: "r3" }),
    ];
    const stats = taskStats(tasks, [], now);
    expect(stats.resolved).toBe(4);
    expect(stats.byType).toEqual({
      jira: 1,
      "pr-work": 0,
      "pr-review": 1,
      issue: 1,
      "free-text": 1,
    });
    expect(stats.repos).toBe(3);
  });

  it("has no per-day counts until the done times load", () => {
    expect(taskStats([makeTask({ status: "done" })], undefined, now).perDay).toBeNull();
  });

  it("buckets by local calendar day, zero-filled, oldest first", () => {
    const done = (doneAt: Date) => {
      const task = makeTask({ status: "done" });
      return { task, time: { taskId: task.id, doneAt } };
    };
    const lateYesterday = done(new Date(2026, 9, 8, 23, 59));
    const earlyToday = done(new Date(2026, 9, 9, 0, 1));
    const firstDay = done(new Date(2026, 8, 30, 0, 0));
    const tooOld = done(new Date(2026, 8, 29, 23, 59));
    const all = [lateYesterday, earlyToday, firstDay, tooOld];

    const stats = taskStats(
      all.map((d) => d.task),
      all.map((d) => d.time),
      now,
    );
    expect(stats.resolved).toBe(4);
    const perDay = stats.perDay!;
    expect(perDay).toHaveLength(STATS_DAYS);
    expect(perDay[0]!.date).toEqual(new Date(2026, 8, 30));
    expect(perDay.at(-1)!.date).toEqual(new Date(2026, 9, 9));
    expect(perDay.map((d) => d.count)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  });

  it("falls back to updatedAt only for done tasks missing from the done times", () => {
    const listed = makeTask({ status: "done", updatedAt: new Date(2026, 9, 9, 9) });
    const old = makeTask({ status: "done", updatedAt: new Date(2026, 9, 7, 9) });
    const times = [{ taskId: listed.id, doneAt: new Date(2026, 9, 5, 9) }];

    const counts = taskStats([listed, old], times, now).perDay!.map((d) => d.count);
    expect(counts).toEqual([0, 0, 0, 0, 0, 1, 0, 1, 0, 0]);
  });

  describe("across a DST change", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("still covers ten distinct local days", () => {
      vi.stubEnv("TZ", "Europe/Oslo");
      // Summer time starts on 29 March 2026 in Oslo.
      const march = new Date(2026, 2, 31, 12);
      const task = makeTask({ status: "done" });
      const perDay = taskStats(
        [task],
        [{ taskId: task.id, doneAt: new Date(2026, 2, 29, 0, 30) }],
        march,
      ).perDay!;

      expect(perDay.map((d) => d.date.getDate())).toEqual([22, 23, 24, 25, 26, 27, 28, 29, 30, 31]);
      expect(perDay.every((d) => d.date.getHours() === 0)).toBe(true);
      expect(perDay.map((d) => d.count)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
    });
  });
});

describe("day labels", () => {
  it("names today and spells out older days", () => {
    expect(dayLabel(new Date(2026, 9, 9), now, 0)).toBe("Today: 0 resolved");
    expect(dayLabel(new Date(2026, 9, 8), now, 3)).toBe("Thu 8 Oct: 3 resolved");
    expect(shortDayLabel(new Date(2026, 9, 9), now)).toBe("Today");
    expect(shortDayLabel(new Date(2026, 9, 8), now)).toBe("Thu 8");
  });
});

describe("usageStats", () => {
  const usage = (taskId: string, at: Date, outputTokens: number, costUsd: number | null) => ({
    taskId,
    stepId: `${taskId}-${at.getTime()}`,
    at,
    inputTokens: 0,
    outputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd,
  });

  it("adds up usage per local day and per repo, most tokens first", () => {
    const a = makeTask({ repoId: "r1" });
    const b = makeTask({ repoId: "r2" });
    const stats = usageStats(
      [
        usage(a.id, new Date(2026, 9, 9, 1, 0), 10, 0.1),
        usage(b.id, new Date(2026, 9, 9, 23, 0), 30, null),
        usage(a.id, new Date(2026, 9, 8, 12, 0), 5, 0.2),
        // Older than the chart, still counted for its repo.
        usage(a.id, new Date(2026, 8, 1, 12, 0), 100, 1),
        // A task that is not loaded.
        usage("gone", new Date(2026, 9, 9, 12, 0), 7, null),
      ],
      [a, b],
      now,
    );
    expect(stats.perDay).toHaveLength(STATS_DAYS);
    expect(stats.perDay.at(-1)!.date).toEqual(new Date(2026, 9, 9));
    expect(stats.perDay.at(-1)!.total).toMatchObject({ tokens: 47, costPartial: true });
    expect(stats.perDay.at(-1)!.total.costUsd).toBeCloseTo(0.1);
    expect(stats.perDay.at(-2)!.total).toMatchObject({ tokens: 5, costUsd: 0.2 });
    expect(stats.perDay[0]!.total).toMatchObject({ tokens: 0, costUsd: null });
    expect(stats.perRepo.map((r) => [r.repoId, r.total.tokens])).toEqual([
      ["r1", 115],
      ["r2", 30],
    ]);
    expect(stats.perRepo[1]!.total.costUsd).toBeNull();
  });
});

describe("repoActivityBuckets", () => {
  // `now` is Friday 9 Oct 2026, 15:00 local.
  const step = (taskId: string, at: Date) => ({
    taskId,
    stepId: `${taskId}-${at.getTime()}-${Math.random()}`,
    at,
    inputTokens: 0,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: null,
  });

  it("covers 30 local days ending today, zero-filled, counting steps per repo", () => {
    const a = makeTask({ repoId: "r1" });
    const b = makeTask({ repoId: "r2" });
    const { unit, buckets } = repoActivityBuckets(
      [
        step(a.id, new Date(2026, 9, 9, 0, 0)),
        step(a.id, new Date(2026, 9, 9, 14, 0)),
        step(b.id, new Date(2026, 9, 9, 9, 0)),
        step(b.id, new Date(2026, 8, 10, 0, 0)),
        // Day 31, before the window.
        step(a.id, new Date(2026, 8, 9, 23, 59)),
        // A task that is not loaded.
        step("gone", new Date(2026, 9, 9, 12, 0)),
      ],
      [a, b],
      now,
      "30",
    );
    expect(unit).toBe("day");
    expect(buckets).toHaveLength(30);
    expect(buckets[0]!.start).toEqual(new Date(2026, 8, 10));
    expect(buckets.at(-1)!.start).toEqual(new Date(2026, 9, 9));
    expect(buckets.at(-1)!.end).toEqual(new Date(2026, 9, 10));
    expect(buckets.at(-1)!.total).toBe(3);
    expect(buckets.at(-1)!.top).toEqual([
      { repoId: "r1", count: 2 },
      { repoId: "r2", count: 1 },
    ]);
    expect(buckets[0]!.total).toBe(1);
    expect(buckets.slice(1, -1).every((b) => b.total === 0 && b.top.length === 0)).toBe(true);
  });

  it("lists the top five repos, most first and ties by id, but totals all of them", () => {
    const tasks = ["r7", "r6", "r5", "r4", "r3", "r2", "r1"].map((repoId) => makeTask({ repoId }));
    const counts = [1, 1, 2, 2, 3, 1, 4];
    const rows = tasks.flatMap((t, i) =>
      Array.from({ length: counts[i]! }, (_, k) => step(t.id, new Date(2026, 9, 9, 10, k))),
    );
    const today = repoActivityBuckets(rows, tasks, now, "30").buckets.at(-1)!;
    expect(today.total).toBe(14);
    expect(today.top).toEqual([
      { repoId: "r1", count: 4 },
      { repoId: "r3", count: 3 },
      { repoId: "r4", count: 2 },
      { repoId: "r5", count: 2 },
      { repoId: "r2", count: 1 },
    ]);
  });

  it("buckets 90 days by week from Monday, the first one clipped", () => {
    const a = makeTask();
    const { unit, buckets } = repoActivityBuckets(
      [step(a.id, new Date(2026, 6, 12, 8)), step(a.id, new Date(2026, 9, 5, 0, 0))],
      [a],
      now,
      "90",
    );
    expect(unit).toBe("week");
    // 89 days before 9 Oct is Sun 12 Jul: a one-day first week.
    expect(buckets[0]!.start).toEqual(new Date(2026, 6, 12));
    expect(buckets[0]!.end).toEqual(new Date(2026, 6, 13));
    expect(buckets[0]!.total).toBe(1);
    expect(buckets.slice(1).every((b) => b.start.getDay() === 1)).toBe(true);
    expect(buckets.at(-1)!.start).toEqual(new Date(2026, 9, 5));
    expect(buckets.at(-1)!.end).toEqual(new Date(2026, 9, 12));
    expect(buckets.at(-1)!.total).toBe(1);
    expect(buckets).toHaveLength(14);
  });

  it("buckets 365 days by calendar month", () => {
    const a = makeTask();
    const { unit, buckets } = repoActivityBuckets(
      [step(a.id, new Date(2025, 9, 9, 12)), step(a.id, new Date(2025, 9, 10, 12))],
      [a],
      now,
      "365",
    );
    expect(unit).toBe("month");
    expect(buckets).toHaveLength(13);
    expect(buckets[0]!.start).toEqual(new Date(2025, 9, 10));
    expect(buckets[0]!.end).toEqual(new Date(2025, 10, 1));
    expect(buckets[0]!.total).toBe(1);
    expect(buckets.at(-1)!.start).toEqual(new Date(2026, 9, 1));
  });

  it("starts Forever at the month of the earliest counted step", () => {
    const a = makeTask();
    const { buckets } = repoActivityBuckets(
      [
        step(a.id, new Date(2026, 6, 20)),
        step(a.id, new Date(2026, 9, 1)),
        step("gone", new Date(2020, 0, 1)),
      ],
      [a],
      now,
      "all",
    );
    expect(buckets.map((b) => [b.start.getMonth(), b.total])).toEqual([
      [6, 1],
      [7, 0],
      [8, 0],
      [9, 1],
    ]);
    expect(buckets[0]!.start).toEqual(new Date(2026, 6, 1));
  });

  it("gives Forever with no steps a single empty bucket holding today", () => {
    const { buckets } = repoActivityBuckets([], [], now, "all");
    expect(buckets).toHaveLength(1);
    expect(buckets[0]!.start).toEqual(new Date(2026, 9, 9));
    expect(buckets[0]!.end).toEqual(new Date(2026, 10, 1));
    expect(buckets[0]!.total).toBe(0);
  });

  describe("across a DST change", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("keeps the change day whole", () => {
      vi.stubEnv("TZ", "Europe/Oslo");
      const a = makeTask();
      const { buckets } = repoActivityBuckets(
        [
          step(a.id, new Date(2026, 2, 29, 0, 0)),
          step(a.id, new Date(2026, 2, 29, 23, 59)),
          step(a.id, new Date(2026, 2, 30, 0, 0)),
        ],
        [a],
        new Date(2026, 2, 31, 12),
        "30",
      );
      expect(buckets.every((b) => b.start.getHours() === 0)).toBe(true);
      const day = buckets.find((b) => b.start.getDate() === 29 && b.start.getMonth() === 2)!;
      expect(day.total).toBe(2);
      expect(day.end).toEqual(new Date(2026, 2, 30));
    });
  });
});

describe("activity labels", () => {
  it("labels days, weeks and months", () => {
    expect(activityPeriodLabel({ start: new Date(2026, 9, 9) }, "day", now)).toBe("Today");
    expect(activityPeriodLabel({ start: new Date(2026, 9, 8) }, "day", now)).toBe("Thu 8 Oct");
    expect(activityPeriodLabel({ start: new Date(2026, 9, 5) }, "week", now)).toBe("Week of 5 Oct");
    expect(activityPeriodLabel({ start: new Date(2026, 9, 1) }, "month", now)).toBe("Oct 2026");

    expect(activityTickLabel({ start: new Date(2026, 9, 9) }, "day", now)).toBe("Today");
    expect(activityTickLabel({ start: new Date(2026, 9, 8) }, "day", now)).toBe("Thu 8");
    expect(activityTickLabel({ start: new Date(2026, 9, 5) }, "week", now)).toBe("5 Oct");
    expect(activityTickLabel({ start: new Date(2026, 9, 1) }, "month", now)).toBe("Oct");
    expect(
      activityTickLabel({ start: new Date(2026, 9, 1) }, "month", now, new Date(2025, 9, 10)),
    ).toBe("Oct 26");
  });
});
