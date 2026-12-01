import type { RepoIssue, RepoJiraIssue } from "@blackwall/shared";
import { describe, expect, it } from "vitest";
import {
  defaultStartScope,
  discoverAttention,
  discoverAttentionLabel,
  discoverSearch,
  explorationDot,
  explorationIssueFromGitHub,
  explorationIssueFromJira,
  explorationIssueKey,
  filterIssueChoices,
  issueChoices,
  explorationOfSearch,
  getLastExploration,
  homeRepoOf,
  isDiscoverSearch,
  keepModeSearch,
  LAST_REPO_REASON,
  liveScopeRepos,
  lockedScopeReason,
  onComposerFocusRequest,
  requestComposerFocus,
  setLastExploration,
  takeComposerFocusRequest,
  validateDiscoverSearch,
  workSearch,
} from "./discover";

describe("Discover search", () => {
  it("keeps only valid Discover params", () => {
    expect(validateDiscoverSearch({})).toEqual({});
    expect(validateDiscoverSearch({ mode: "work", exploration: "e1" })).toEqual({});
    expect(validateDiscoverSearch({ mode: "discover" })).toEqual({ mode: "discover" });
    expect(validateDiscoverSearch({ mode: "discover", exploration: "e1" })).toEqual({
      mode: "discover",
      exploration: "e1",
    });
    expect(validateDiscoverSearch({ mode: "discover", exploration: 3 })).toEqual({
      mode: "discover",
    });
  });

  it("reads the mode and the open exploration", () => {
    expect(isDiscoverSearch({ mode: "discover" })).toBe(true);
    expect(isDiscoverSearch({ file: "a.ts" })).toBe(false);
    expect(isDiscoverSearch(undefined)).toBe(false);
    expect(explorationOfSearch({ mode: "discover", exploration: "e1" })).toBe("e1");
    expect(explorationOfSearch({ exploration: "e1" })).toBeUndefined();
  });

  it("switches modes over Work's own search", () => {
    const work = { file: "a.ts" };
    const discover = discoverSearch(work, "e1");
    expect(discover).toEqual({ file: "a.ts", mode: "discover", exploration: "e1" });
    expect(discoverSearch(work, undefined)).toEqual({ file: "a.ts", mode: "discover" });
    expect(workSearch(discover)).toEqual(work);
  });

  it("keeps Discover's params on a Work navigation made while Discover shows", () => {
    const prev = { mode: "discover", exploration: "e1", pr: "x" };
    expect(keepModeSearch(prev, {})).toEqual({ mode: "discover", exploration: "e1" });
    expect(keepModeSearch(prev, { item: "b1" })).toEqual({
      item: "b1",
      mode: "discover",
      exploration: "e1",
    });
    expect(keepModeSearch({ mode: "discover" }, {})).toEqual({ mode: "discover" });
    // In Work it leaves the navigation alone, and never adds Discover.
    expect(keepModeSearch({ pr: "x" }, { item: "b1", mode: "discover" })).toEqual({ item: "b1" });
  });

  it("remembers the last exploration in memory", () => {
    setLastExploration("e2");
    expect(getLastExploration()).toBe("e2");
    setLastExploration(undefined);
    expect(getLastExploration()).toBeUndefined();
  });
});

describe("scope", () => {
  const repos = [
    { id: "r1", exists: true },
    { id: "r2", exists: true },
    { id: "r3", exists: false },
  ];

  it("keeps the registered scope repos in order, home first", () => {
    expect(liveScopeRepos(["r2", "gone", "r1"], repos).map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(homeRepoOf(["gone", "r1"], repos)?.id).toBe("r1");
    expect(homeRepoOf(["gone"], repos)).toBeUndefined();
    expect(liveScopeRepos(["r1"], undefined)).toEqual([]);
  });

  it("starts from Work's selected repo when it is usable", () => {
    expect(defaultStartScope("r1", repos)).toEqual(["r1"]);
    expect(defaultStartScope("r3", repos)).toEqual([]);
    expect(defaultStartScope(null, repos)).toEqual([]);
    expect(defaultStartScope("r1", undefined)).toEqual([]);
  });

  it("locks the last repo in the scope", () => {
    expect(lockedScopeReason(["r1"], "r1")).toBe(LAST_REPO_REASON);
    expect(lockedScopeReason(["r1", "r2"], "r1")).toBeNull();
    expect(lockedScopeReason([], "r1")).toBeNull();
  });
});

describe("discoverAttention", () => {
  const e = (id: string, busy = false, unread = false) => ({ id, busy, unread });

  it("is null when nothing answers or waits", () => {
    expect(discoverAttention(undefined, undefined, false)).toBeNull();
    expect(discoverAttention([e("a"), e("b")], undefined, false)).toBeNull();
  });

  it("puts an answering exploration before unread replies", () => {
    expect(discoverAttention([e("a", true), e("b", false, true)], undefined, false)).toEqual({
      kind: "working",
      count: 1,
    });
  });

  it("counts unread replies", () => {
    expect(discoverAttention([e("a", false, true), e("b", false, true)], undefined, false)).toEqual(
      { kind: "unread", count: 2 },
    );
  });

  it("ignores the open exploration's reply only while Discover shows", () => {
    const list = [e("a", false, true)];
    expect(discoverAttention(list, "a", true)).toBeNull();
    expect(discoverAttention(list, "a", false)).toEqual({ kind: "unread", count: 1 });
    expect(discoverAttention(list, "b", true)).toEqual({ kind: "unread", count: 1 });
  });

  it("labels the dot for screen readers", () => {
    expect(discoverAttentionLabel(null)).toBe("");
    expect(discoverAttentionLabel({ kind: "working", count: 2 })).toBe(", answering");
    expect(discoverAttentionLabel({ kind: "unread", count: 1 })).toBe(", 1 new reply");
    expect(discoverAttentionLabel({ kind: "unread", count: 3 })).toBe(", 3 new replies");
  });

  it("gives each row its own dot", () => {
    expect(explorationDot({ busy: true, unread: true }, true)).toBe("working");
    expect(explorationDot({ busy: false, unread: true }, false)).toBe("unread");
    expect(explorationDot({ busy: false, unread: true }, true)).toBeNull();
    expect(explorationDot({ busy: false, unread: false }, false)).toBeNull();
  });
});

describe("composer focus requests", () => {
  it("goes only to the composer it is aimed at, once", () => {
    const heard: string[] = [];
    const stop = onComposerFocusRequest(() => heard.push("request"));
    requestComposerFocus("e1");
    expect(heard).toEqual(["request"]);
    expect(takeComposerFocusRequest("e2")).toBe(false);
    expect(takeComposerFocusRequest("e1")).toBe(true);
    expect(takeComposerFocusRequest("e1")).toBe(false);
    stop();
    requestComposerFocus("e1");
    expect(heard).toEqual(["request"]);
    takeComposerFocusRequest("e1");
  });
});

describe("attached issues", () => {
  const github: RepoIssue = {
    host: "github.com",
    owner: "acme",
    repo: "app",
    number: 12,
    title: "Login fails",
    url: "https://github.com/acme/app/issues/12",
    author: "kari",
    updatedAt: new Date("2026-10-14T10:00:00.000Z"),
    repoId: "r1",
    connectionId: "c1",
    assignees: [],
    labels: ["bug", "auth"],
    excerpt: "Steps",
  };
  const jira: RepoJiraIssue = {
    host: "acme.atlassian.net",
    key: "ABC-7",
    title: "Speed up search",
    url: "https://acme.atlassian.net/browse/ABC-7",
    issueType: "Story",
    status: "To Do",
    author: null,
    assignee: null,
    labels: ["perf"],
    excerpt: "",
    updatedAt: new Date("2026-10-14T10:00:00.000Z"),
    repoId: "r1",
    connectionId: "j1",
  };

  it("builds the attachment from a listed issue", () => {
    expect(explorationIssueFromGitHub(github)).toEqual({
      kind: "github-issue",
      url: "https://github.com/acme/app/issues/12",
      owner: "acme",
      repo: "app",
      number: 12,
      connectionId: "c1",
      title: "Login fails",
    });
    expect(explorationIssueFromJira(jira)).toEqual({
      kind: "jira-issue",
      key: "ABC-7",
      connectionId: "j1",
      title: "Speed up search",
      url: "https://acme.atlassian.net/browse/ABC-7",
    });
    expect(explorationIssueKey(explorationIssueFromGitHub(github))).toBe("#12");
    expect(explorationIssueKey(explorationIssueFromJira(jira))).toBe("ABC-7");
  });

  it("lists a repo's GitHub issues before its Jira issues", () => {
    const rows = issueChoices({ id: "r1", name: "app" }, [github], [jira]);
    expect(rows.map((r) => [r.repoName, r.key, r.issue.kind])).toEqual([
      ["app", "#12", "github-issue"],
      ["app", "ABC-7", "jira-issue"],
    ]);
  });

  it("filters by key, title and labels, every word, case-insensitive", () => {
    const rows = issueChoices({ id: "r1", name: "app" }, [github], [jira]);
    const keys = (query: string) => filterIssueChoices(rows, query).map((r) => r.key);
    expect(keys("  ")).toEqual(["#12", "ABC-7"]);
    expect(keys("abc-7")).toEqual(["ABC-7"]);
    expect(keys("#12")).toEqual(["#12"]);
    expect(keys("LOGIN")).toEqual(["#12"]);
    expect(keys("perf search")).toEqual(["ABC-7"]);
    expect(keys("perf login")).toEqual([]);
  });
});
