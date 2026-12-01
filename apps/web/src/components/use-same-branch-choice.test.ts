import type { Task, TaskOrigin } from "@blackwall/shared";
import { describe, expect, it } from "vitest";
import { makeTask } from "../test-fixtures";
import { busySiblings, originSubject, waitingFor } from "./use-same-branch-choice";

const prOrigin = (number: number, owner = "acme", repo = "app"): TaskOrigin => ({
  kind: "github-pr",
  url: `https://github.com/${owner}/${repo}/pull/${number}`,
  owner,
  repo,
  number,
  connectionId: null,
});

const pr42 = prOrigin(42);

const issueOrigin = (number: number, owner = "acme", repo = "app"): TaskOrigin => ({
  kind: "github-issue",
  url: `https://github.com/${owner}/${repo}/issues/${number}`,
  owner,
  repo,
  number,
  connectionId: null,
});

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

  it("returns nothing for a free-text origin, or an issue with a PR's number", () => {
    const sameLooking = prTask({ repoId: "r1", origin: pr42 });
    expect(busySiblings([sameLooking], { kind: "free-text" }, "r1")).toEqual([]);
    expect(busySiblings([sameLooking], issueOrigin(42), "r1")).toEqual([]);
  });

  describe("GitHub issues", () => {
    const issue42 = issueOrigin(42);

    it("matches a queued or running task on the same issue, ignoring owner and repo case", () => {
      const queued = makeTask({ repoId: "r1", origin: issueOrigin(42, "Acme", "App") });
      const running = makeTask({ repoId: "r1", status: "running", origin: issue42 });
      expect(busySiblings([queued, running], issueOrigin(42, "ACME", "app"), "r1")).toEqual([
        queued,
        running,
      ]);
    });

    it("ignores other numbers, repos, archived or done tasks and PRs", () => {
      const tasks = [
        makeTask({ repoId: "r1", origin: issueOrigin(43) }),
        makeTask({ repoId: "r2", origin: issue42 }),
        makeTask({ repoId: "r1", origin: issueOrigin(42, "acme", "lib") }),
        makeTask({ repoId: "r1", origin: issue42, archivedAt: new Date() }),
        makeTask({ repoId: "r1", origin: issue42, status: "done" }),
        prTask({ repoId: "r1", origin: pr42 }),
      ];
      expect(busySiblings(tasks, issue42, "r1")).toEqual([]);
    });
  });

  describe("Jira issues", () => {
    const jira = (key: string, connectionId: string | null): TaskOrigin => ({
      kind: "jira-issue",
      key,
      connectionId,
    });

    it("matches the same key on the same connection, or when either has none", () => {
      const same = makeTask({ repoId: "r1", origin: jira("ABC-1", "c1") });
      const noConnection = makeTask({ repoId: "r1", origin: jira("ABC-1", null) });
      expect(busySiblings([same, noConnection], jira("ABC-1", "c1"), "r1")).toEqual([
        same,
        noConnection,
      ]);
      expect(busySiblings([same], jira("ABC-1", null), "r1")).toEqual([same]);
    });

    it("ignores another key, or the same key on another connection", () => {
      const otherKey = makeTask({ repoId: "r1", origin: jira("ABC-2", "c1") });
      const otherSite = makeTask({ repoId: "r1", origin: jira("ABC-1", "c2") });
      expect(busySiblings([otherKey, otherSite], jira("ABC-1", "c1"), "r1")).toEqual([]);
    });
  });
});

describe("waitingFor", () => {
  it("returns the running tasks on the same PR", () => {
    const waits = prTask({ repoId: "r1", origin: pr42 });
    const running = prTask({ repoId: "r1", origin: pr42, status: "running" });
    const otherPr = prTask({ repoId: "r1", origin: prOrigin(43), status: "running" });
    expect(waitingFor([waits, running, otherPr], waits)).toEqual([running]);
  });

  it("leaves out queued and needs-you siblings and the task itself", () => {
    const waits = prTask({ repoId: "r1", origin: pr42 });
    const queued = prTask({ repoId: "r1", origin: pr42 });
    const atGate = prTask({ repoId: "r1", origin: pr42, status: "needs-you" });
    expect(waitingFor([waits, queued, atGate], waits)).toEqual([]);
  });

  it("returns the running tasks on the same issue", () => {
    const waits = makeTask({ repoId: "r1", origin: issueOrigin(7) });
    const running = makeTask({ repoId: "r1", origin: issueOrigin(7), status: "running" });
    expect(waitingFor([waits, running], waits)).toEqual([running]);
  });

  it("returns nothing when the task is parallel, not queued or free-text", () => {
    const running = prTask({ repoId: "r1", origin: pr42, status: "running" });
    const parallel = prTask({ repoId: "r1", origin: pr42, parallel: true });
    const atGate = prTask({ repoId: "r1", origin: pr42, status: "needs-you" });
    const freeText = makeTask({ repoId: "r1" });
    for (const task of [parallel, atGate, freeText]) {
      expect(waitingFor([running, task], task)).toEqual([]);
    }
  });
});

describe("originSubject", () => {
  it("names pull requests and issues", () => {
    expect(originSubject(pr42)).toBe("pull request");
    expect(originSubject(issueOrigin(7))).toBe("issue");
    expect(originSubject({ kind: "jira-issue", key: "ABC-1", connectionId: null })).toBe("issue");
  });
});
