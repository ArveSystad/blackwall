import type { Task, TaskOrigin } from "@blackwall/shared";
import { describe, expect, it } from "vitest";
import { makeTask } from "../test-fixtures";
import { busySiblings } from "./use-same-branch-choice";

const prOrigin = (number: number, owner = "acme", repo = "app"): TaskOrigin => ({
  kind: "github-pr",
  url: `https://github.com/${owner}/${repo}/pull/${number}`,
  owner,
  repo,
  number,
  connectionId: null,
});

const pr42 = prOrigin(42);

/** A task on a PR; PR tasks need a mode. */
const prTask = (overrides: Partial<Task> = {}) => makeTask({ mode: "work", ...overrides });

describe("busySiblings", () => {
  it("matches a queued or running task on the same PR, ignoring owner and repo case", () => {
    const queued = prTask({ repoId: "r1", origin: prOrigin(42, "Acme", "App") });
    const running = prTask({
      repoId: "r1",
      status: "running",
      origin: prOrigin(42, "ACME", "app"),
    });
    const other = prTask({ repoId: "r1", origin: prOrigin(43) });
    const found = busySiblings([queued, running, other], prOrigin(42, "acme", "APP"), "r1");
    expect(found).toEqual([queued, running]);
  });

  it("ignores archived tasks", () => {
    const archived = prTask({ repoId: "r1", origin: pr42, archivedAt: new Date() });
    expect(busySiblings([archived], pr42, "r1")).toEqual([]);
  });

  it("ignores tasks that are done, need the user or are interrupted", () => {
    const statuses = ["done", "needs-you", "interrupted"] as const;
    const tasks = statuses.map((status) => prTask({ repoId: "r1", origin: pr42, status }));
    expect(busySiblings(tasks, pr42, "r1")).toEqual([]);
  });

  it("ignores tasks of another repo", () => {
    const elsewhere = prTask({ repoId: "r2", origin: pr42 });
    expect(busySiblings([elsewhere], pr42, "r1")).toEqual([]);
  });

  it("ignores other PR numbers and tasks that are not PRs", () => {
    const otherPr = prTask({ repoId: "r1", origin: prOrigin(43) });
    const freeText = makeTask({ repoId: "r1", origin: { kind: "free-text" } });
    const issue = makeTask({
      repoId: "r1",
      origin: {
        kind: "github-issue",
        url: "https://github.com/acme/app/issues/42",
        owner: "acme",
        repo: "app",
        number: 42,
        connectionId: null,
      },
    });
    expect(busySiblings([otherPr, freeText, issue], pr42, "r1")).toEqual([]);
  });

  it("ignores a PR of another owner or repo with the same number", () => {
    const fork = prTask({ repoId: "r1", origin: prOrigin(42, "someone", "app") });
    const otherRepo = prTask({ repoId: "r1", origin: prOrigin(42, "acme", "lib") });
    expect(busySiblings([fork, otherRepo], pr42, "r1")).toEqual([]);
  });

  it("returns nothing for a non-PR origin", () => {
    const sameLooking = prTask({ repoId: "r1", origin: pr42 });
    expect(busySiblings([sameLooking], { kind: "free-text" }, "r1")).toEqual([]);
    expect(
      busySiblings(
        [sameLooking],
        {
          kind: "github-issue",
          url: "https://github.com/acme/app/issues/42",
          owner: "acme",
          repo: "app",
          number: 42,
          connectionId: null,
        },
        "r1",
      ),
    ).toEqual([]);
  });
});
