import { readFileSync } from "node:fs";
import type { ReviewFinding } from "@blackwall/shared";
import { describe, expect, it, vi } from "vitest";
import { createGitHubClient, GitHubError } from "./client.js";
import { informFromPullRequest } from "./inform.js";
import { assembleIssue, informFromIssue, renderIssue } from "./issue.js";
import {
  findRepoForPullRequest,
  parseIssueUrl,
  parsePullRequestUrl,
  parseRemoteSlug,
  type PullRequestRef,
} from "./pr-ref.js";
import {
  assemblePullRequest,
  findJiraKey,
  groupReviewThreads,
  renderPullRequestComments,
} from "./pull-request.js";
import { buildReviewPayload, commentableLines } from "./review.js";
import {
  COMMENT_SIGNATURE,
  HUMAN_COMMENT_SIGNATURE,
  signComment,
  signHumanComment,
} from "./signature.js";

const fixturePath = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);
const fixtureText = (name: string) => readFileSync(fixturePath(name), "utf8");
const jiraFixtureText = (name: string) =>
  readFileSync(new URL(`../jira/fixtures/${name}`, import.meta.url), "utf8");

const TOKEN = "ghp_secret_token";
const GHE = { baseUrl: "https://acme.ghe.com", token: TOKEN };
const PR = { owner: "acme", repo: "shop", number: 42 };
const ISSUE = { owner: "acme", repo: "shop", number: 7 };
const DIFF = fixtureText("pr-42.diff");

const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8" } });

/** Serves the recorded PR fixtures under the GHE.com API root, like GitHub would. */
function recordedGitHub() {
  return vi.fn<typeof fetch>((input, init) => {
    const url = new URL(String(input));
    const accept = new Headers(init?.headers).get("accept") ?? "";
    const path = url.pathname;
    if (path === "/repos/acme/shop/pulls/42") {
      return Promise.resolve(
        accept.includes("diff")
          ? new Response(DIFF, { headers: { "content-type": "text/plain; charset=utf-8" } })
          : json(fixtureText("pr-42.json")),
      );
    }
    if (path === "/repos/acme/shop/pulls/42/comments")
      return Promise.resolve(json(fixtureText("review-comments-42.json")));
    if (path === "/repos/acme/shop/issues/42/comments")
      return Promise.resolve(json(fixtureText("issue-comments-42.json")));
    if (path === "/repos/acme/shop/issues/42")
      return Promise.resolve(json(fixtureText("issue-is-pr.json")));
    if (path === "/repos/acme/shop/issues/7")
      return Promise.resolve(json(fixtureText("issue.json")));
    if (path === "/repos/acme/shop/issues/7/comments")
      return Promise.resolve(json(fixtureText("issue-comments.json")));
    if (path === "/repos/acme/shop/pulls/42/reviews")
      return Promise.resolve(json(fixtureText("reviews-42.json")));
    if (path === "/rest/api/3/issue/ABC-123")
      return Promise.resolve(json(jiraFixtureText("issue-abc-123.json")));
    if (path === "/rest/api/3/issue/ABC-123/comment")
      return Promise.resolve(json(jiraFixtureText("comments-abc-123.json")));
    if (path === "/rest/api/3/issue/ABC-100")
      return Promise.resolve(json(jiraFixtureText("parent-abc-100.json")));
    return Promise.resolve(json('{"message":"Not Found"}', 404));
  });
}

describe("parsePullRequestUrl", () => {
  it("parses github.com and GHE PR links, with sub-pages", () => {
    expect(parsePullRequestUrl(" https://github.com/acme/shop/pull/42 ")).toEqual({
      baseUrl: "https://github.com",
      host: "github.com",
      owner: "acme",
      repo: "shop",
      number: 42,
      url: "https://github.com/acme/shop/pull/42",
    });
    expect(parsePullRequestUrl("https://ACME.ghe.com/team/api/pull/7/files#diff-1")).toEqual({
      baseUrl: "https://acme.ghe.com",
      host: "acme.ghe.com",
      owner: "team",
      repo: "api",
      number: 7,
      url: "https://acme.ghe.com/team/api/pull/7",
    });
    expect(parsePullRequestUrl("https://www.github.com/acme/shop/pulls/3")?.host).toBe(
      "github.com",
    );
  });

  it("rejects other links", () => {
    expect(parsePullRequestUrl("acme/shop#42")).toBeUndefined();
    expect(parsePullRequestUrl("https://github.com/acme/shop/issues/42")).toBeUndefined();
    expect(parsePullRequestUrl("https://github.com/acme/shop/pull/0")).toBeUndefined();
    expect(parsePullRequestUrl("ftp://github.com/acme/shop/pull/1")).toBeUndefined();
  });
});

describe("parseIssueUrl", () => {
  it("parses github.com and GHE issue links, with a trailing slash or anchor", () => {
    expect(parseIssueUrl(" https://github.com/acme/shop/issues/7/ ")).toEqual({
      baseUrl: "https://github.com",
      host: "github.com",
      owner: "acme",
      repo: "shop",
      number: 7,
      url: "https://github.com/acme/shop/issues/7",
    });
    expect(parseIssueUrl("https://ACME.ghe.com/team/api/issues/12#issuecomment-1")).toEqual({
      baseUrl: "https://acme.ghe.com",
      host: "acme.ghe.com",
      owner: "team",
      repo: "api",
      number: 12,
      url: "https://acme.ghe.com/team/api/issues/12",
    });
    expect(parseIssueUrl("https://www.github.com/acme/shop/issues/3")?.url).toBe(
      "https://github.com/acme/shop/issues/3",
    );
  });

  it("rejects pull request and other links", () => {
    expect(parseIssueUrl("https://github.com/acme/shop/pull/7")).toBeUndefined();
    expect(parseIssueUrl("https://github.com/acme/shop/issues")).toBeUndefined();
    expect(parseIssueUrl("https://github.com/acme/shop/issues/0")).toBeUndefined();
    expect(parseIssueUrl("acme/shop#7")).toBeUndefined();
  });
});

describe("repo matching", () => {
  const ref = parsePullRequestUrl("https://github.com/Acme/Shop/pull/42") as PullRequestRef;

  it("reads owner/repo from https, ssh and scp-like remotes", () => {
    expect(parseRemoteSlug("https://github.com/acme/shop.git")).toEqual({
      host: "github.com",
      owner: "acme",
      repo: "shop",
    });
    expect(parseRemoteSlug("git@acme.ghe.com:team/api.git")).toEqual({
      host: "acme.ghe.com",
      owner: "team",
      repo: "api",
    });
    expect(parseRemoteSlug("ssh://git@ssh.github.com:443/acme/shop")?.host).toBe("github.com");
    expect(parseRemoteSlug("C:\\code\\shop")).toBeUndefined();
    expect(parseRemoteSlug("https://github.com/acme")).toBeUndefined();
  });

  it("finds the registered repo by host and owner/repo, case-insensitively", () => {
    const repos = [
      { id: "r1", remoteUrl: null },
      { id: "r2", remoteUrl: "git@github.com:acme/shop-legacy.git" },
      { id: "r3", remoteUrl: "https://acme.ghe.com/acme/shop.git" },
      { id: "r4", remoteUrl: "git@github.com:acme/shop.git" },
    ];
    expect(findRepoForPullRequest(repos, ref)?.id).toBe("r4");
    expect(findRepoForPullRequest(repos.slice(0, 3), ref)).toBeUndefined();
    const issue = parseIssueUrl("https://acme.ghe.com/ACME/shop/issues/7");
    expect(issue && findRepoForPullRequest(repos, issue)?.id).toBe("r3");
  });
});

describe("findJiraKey", () => {
  it("prefers the branch, in any case, then an upper-case key in the title", () => {
    expect(findJiraKey("fix/abc-123-invoice-totals", "Round totals")).toBe("ABC-123");
    expect(findJiraKey("ABC-9", "")).toBe("ABC-9");
    expect(findJiraKey("main", "ABC-77: Round totals")).toBe("ABC-77");
    expect(findJiraKey("main", "[ABC-77] Round totals")).toBe("ABC-77");
  });

  it("ignores keys that are not at a branch segment start or are lower case in the title", () => {
    expect(findJiraKey("feature/round-abc-123", "Support utf-8 export")).toBeUndefined();
  });
});

describe("assemblePullRequest", () => {
  const context = assemblePullRequest(PR, {
    pullRequest: JSON.parse(fixtureText("pr-42.json")),
    diff: DIFF,
    reviewComments: JSON.parse(fixtureText("review-comments-42.json")),
    issueComments: JSON.parse(fixtureText("issue-comments-42.json")),
    reviews: JSON.parse(fixtureText("reviews-42.json")),
  });

  it("flattens the PR metadata", () => {
    expect(context).toMatchObject({
      number: 42,
      title: "Round invoice totals once",
      state: "open",
      author: "ada",
      labels: ["bug", "billing"],
      headRef: "fix/abc-123-invoice-totals-are-rounded-twice",
      headSha: "9f1c2d3e4b5a69788796a5b4c3d2e1f009182736",
      baseRef: "main",
      stats: { additions: 4, deletions: 3, changedFiles: 2 },
    });
  });

  it("groups replies into their review thread, oldest first", () => {
    expect(context.threads).toEqual([
      expect.objectContaining({
        path: "src/invoices/totals.ts",
        line: 6,
        comments: [
          expect.objectContaining({ author: "grace", body: expect.stringContaining("overflow") }),
          expect.objectContaining({ author: "ada", body: expect.stringContaining("øre") }),
        ],
      }),
      expect.objectContaining({ path: "src/export/csv.ts", line: 13 }),
    ]);
  });

  it("merges conversation comments and review summaries, skipping empty ones", () => {
    expect(context.conversation.map((c) => [c.author, c.reviewState ?? null])).toEqual([
      ["ada", null],
      ["grace", "CHANGES_REQUESTED"],
    ]);
  });

  it("keeps each conversation item's id and whether it is a comment or a review", () => {
    expect(context.conversation.map((c) => [c.kind, typeof c.id])).toEqual([
      ["comment", "number"],
      ["review", "number"],
    ]);
  });
});

describe("groupReviewThreads", () => {
  it("groups replies under their root with its position, side and link", () => {
    const threads = groupReviewThreads([
      {
        id: 2,
        path: "src/a.ts",
        body: " Agreed. ",
        user: { login: "ada" },
        created_at: "2026-10-02T10:00:00Z",
        in_reply_to_id: 1,
      },
      {
        id: 1,
        path: "src/a.ts",
        line: 12,
        original_line: 10,
        start_line: 9,
        side: "LEFT",
        body: "Off by one?",
        user: { login: "grace" },
        created_at: "2026-10-01T10:00:00Z",
        diff_hunk: "@@ -1 +1 @@",
        html_url: "https://github.com/acme/shop/pull/42#discussion_r1",
      },
      {
        id: 3,
        path: "src/b.ts",
        line: null,
        original_line: 5,
        body: "Old remark",
        created_at: "2026-10-03T10:00:00Z",
      },
    ]);
    expect(threads).toEqual([
      {
        id: 1,
        path: "src/a.ts",
        line: 12,
        originalLine: 10,
        startLine: 9,
        side: "LEFT",
        outdated: false,
        url: "https://github.com/acme/shop/pull/42#discussion_r1",
        diffHunk: "@@ -1 +1 @@",
        comments: [
          { id: 1, author: "grace", body: "Off by one?", created: "2026-10-01T10:00:00Z" },
          { id: 2, author: "ada", body: "Agreed.", created: "2026-10-02T10:00:00Z" },
        ],
      },
      {
        id: 3,
        path: "src/b.ts",
        line: null,
        originalLine: 5,
        startLine: null,
        side: "RIGHT",
        outdated: true,
        url: null,
        diffHunk: null,
        comments: [
          { id: 3, author: "unknown", body: "Old remark", created: "2026-10-03T10:00:00Z" },
        ],
      },
    ]);
  });
});

describe("renderPullRequestComments", () => {
  it("is empty without comments", () => {
    expect(renderPullRequestComments({ threads: [], conversation: [] })).toBe("");
  });

  it("renders the conversation, then the review comments", () => {
    const markdown = renderPullRequestComments({
      threads: [
        {
          path: "src/a.ts",
          line: 3,
          diffHunk: null,
          comments: [{ author: "grace", body: "Rename this", created: "2026-10-01T10:00:00Z" }],
        },
      ],
      conversation: [{ author: "ada", body: "Ready for review", created: "2026-10-01T09:00:00Z" }],
    });
    expect(markdown).toBe(
      [
        "### Conversation",
        "",
        "**ada** (2026-10-01):",
        "",
        "Ready for review",
        "",
        "### Review comments",
        "",
        "#### `src/a.ts:3`",
        "",
        "**grace** (2026-10-01):",
        "",
        "Rename this",
      ].join("\n"),
    );
  });
});

describe("informFromPullRequest", () => {
  it("renders the recorded PR with its linked Jira issue as agent context", async () => {
    const fetchImpl = recordedGitHub();
    const result = await informFromPullRequest(GHE, PR, {
      fetch: fetchImpl,
      jira: { baseUrl: "https://acme.atlassian.net", email: "ada@acme.test", token: "jira-tok" },
    });
    expect(result.jiraKey).toBe("ABC-123");
    expect(result.jira?.issue.key).toBe("ABC-123");
    expect(result.markdown).toBe(fixtureText("pr-42.context.md").trimEnd());

    const github = fetchImpl.mock.calls.filter(([url]) => String(url).includes("acme.ghe.com"));
    expect(github.length).toBe(5);
    for (const [url, init] of github) {
      expect(String(url)).toMatch(/^https:\/\/api\.acme\.ghe\.com\/repos\/acme\/shop\//);
      expect(new Headers(init?.headers).get("authorization")).toBe(`token ${TOKEN}`);
    }
  });

  it("only names the Jira key without a Jira connection", async () => {
    const result = await informFromPullRequest(GHE, PR, { fetch: recordedGitHub() });
    expect(result.jira).toBeUndefined();
    expect(result.markdown).toContain("refers to Jira issue ABC-123; no Jira connection");
  });

  it("ignores a key that matches no issue", async () => {
    const fetchImpl = recordedGitHub();
    const result = await informFromPullRequest(GHE, PR, {
      fetch: (input, init) =>
        String(input).includes("atlassian")
          ? Promise.resolve(json("{}", 404))
          : fetchImpl(input, init),
      jira: { baseUrl: "https://acme.atlassian.net", email: "ada@acme.test", token: "jira-tok" },
    });
    expect(result.jiraKey).toBe("ABC-123");
    expect(result.jira).toBeUndefined();
    expect(result.markdown).not.toContain("ABC-123;");
  });

  it("cuts long diffs and says how to see the rest", async () => {
    const result = await informFromPullRequest(GHE, PR, {
      fetch: recordedGitHub(),
      maxDiffChars: 100,
    });
    expect(result.markdown).toContain(`The diff is cut at 100 of ${DIFF.length} characters.`);
    expect(result.markdown).toContain("git diff origin/main...HEAD");
  });
});

describe("GitHub issues", () => {
  const context = assembleIssue(ISSUE, {
    issue: JSON.parse(fixtureText("issue.json")),
    comments: JSON.parse(fixtureText("issue-comments.json")),
  });

  it("flattens the issue and skips empty comments", () => {
    expect(context).toEqual({
      owner: "acme",
      repo: "shop",
      number: 7,
      url: "https://acme.ghe.com/acme/shop/issues/7",
      title: "Invoice export drops the last row",
      description:
        "The CSV export misses the final invoice line.\n\n## Steps\n\n1. Export March\n2. Count rows",
      state: "open",
      author: "grace",
      labels: ["Bug", "billing"],
      conversation: [
        {
          author: "ada",
          body: "Seen it too, only for months with 31 days.",
          created: "2026-10-02T09:00:00Z",
        },
      ],
    });
  });

  it("renders the issue as agent context", () => {
    expect(renderIssue(context)).toBe(
      [
        "## Issue acme/shop#7: Invoice export drops the last row",
        "State: open · Author: grace · Labels: Bug, billing\nhttps://acme.ghe.com/acme/shop/issues/7",
        "### Description\n\nThe CSV export misses the final invoice line.\n\n##### Steps\n\n1. Export March\n2. Count rows",
        "### Conversation\n\n**ada** (2026-10-02):\n\nSeen it too, only for months with 31 days.",
      ].join("\n\n"),
    );
  });

  it("fetches the issue and its comments", async () => {
    const fetchImpl = recordedGitHub();
    const result = await informFromIssue(GHE, ISSUE, { fetch: fetchImpl });
    expect(result.markdown).toBe(renderIssue(context));
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname).sort()).toEqual([
      "/repos/acme/shop/issues/7",
      "/repos/acme/shop/issues/7/comments",
    ]);
  });

  it("refuses an issue link that is really a pull request", async () => {
    await expect(informFromIssue(GHE, PR, { fetch: recordedGitHub() })).rejects.toThrow(
      "acme/shop#42 is a pull request; use the GitHub PR origin",
    );
  });
});

describe("GitHub client", () => {
  it("uses api.github.com for github.com", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(json('{"number":5,"html_url":"https://github.com/acme/shop/pull/5"}', 201)),
    );
    const client = createGitHubClient({ baseUrl: "https://github.com", token: TOKEN }, fetchImpl);
    expect(client.apiUrl).toBe("https://api.github.com");
    await client.createPullRequest({
      owner: "acme",
      repo: "shop",
      head: "feature/abc-1-x",
      base: "main",
      title: "ABC-1: X",
      body: "Summary",
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://api.github.com/repos/acme/shop/pulls");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      head: "feature/abc-1-x",
      base: "main",
      title: "ABC-1: X",
      body: "Summary",
    });
  });

  it("opens an issue and returns its number and link", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        json('{"number":9,"html_url":"https://acme.ghe.com/acme/shop/issues/9"}', 201),
      ),
    );
    const created = await createGitHubClient(GHE, fetchImpl).createIssue({
      owner: "acme",
      repo: "shop",
      title: "Add tests",
      body: "Cover login",
    });
    expect(created).toEqual({ number: 9, url: "https://acme.ghe.com/acme/shop/issues/9" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://api.acme.ghe.com/repos/acme/shop/issues");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ title: "Add tests", body: "Cover login" });
  });

  it("reports a refused issue without the token", async () => {
    for (const status of [403, 404, 410]) {
      const client = createGitHubClient(GHE, () =>
        Promise.resolve(json('{"message":"Issues are disabled for this repo"}', status)),
      );
      const error = await client
        .createIssue({ owner: "acme", repo: "shop", title: "T", body: "B" })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GitHubError);
      expect((error as GitHubError).status).toBe(status);
      expect((error as GitHubError).message).not.toContain(TOKEN);
    }
  });

  it("posts a PR comment on the issue endpoint", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(json('{"id":1,"html_url":"https://acme.ghe.com/x"}', 201)),
    );
    await createGitHubClient(GHE, fetchImpl).addComment(PR, "Done.");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://api.acme.ghe.com/repos/acme/shop/issues/42/comments");
    expect(JSON.parse(String(init?.body))).toEqual({ body: "Done." });
  });

  it("uses /api/v3 on GitHub Enterprise Server", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(json('{"id":1,"html_url":"https://git.acme.test/x"}', 201)),
    );
    const client = createGitHubClient(
      { baseUrl: "https://git.acme.test", token: TOKEN },
      fetchImpl,
    );
    expect(client.apiUrl).toBe("https://git.acme.test/api/v3");
    await client.addComment(PR, "Done.");
    const [url] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://git.acme.test/api/v3/repos/acme/shop/issues/42/comments");
  });

  it("reports failures without the token", async () => {
    const client = createGitHubClient(GHE, () =>
      Promise.resolve(json('{"message":"Bad credentials"}', 401)),
    );
    const error = await client.getPullRequest(PR).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(401);
    expect((error as GitHubError).message).toBe("acme.ghe.com: token rejected");

    const offline = createGitHubClient(GHE, () => Promise.reject(new TypeError("fetch failed")));
    const down = await offline.getPullRequest(PR).catch((e: unknown) => e);
    expect((down as GitHubError).message).toBe("acme.ghe.com: could not connect");
    expect(String((down as GitHubError).message)).not.toContain(TOKEN);

    const denied = createGitHubClient(GHE, () =>
      Promise.resolve(json('{"message":"Resource not accessible by personal access token"}', 403)),
    );
    const forbidden = await denied.getPullRequest(PR).catch((e: unknown) => e);
    expect((forbidden as GitHubError).status).toBe(403);
    expect((forbidden as GitHubError).message).toBe(
      "acme.ghe.com: access denied: Resource not accessible by personal access token",
    );

    const sso = createGitHubClient(GHE, () =>
      Promise.resolve(
        new Response(`{"message":"SAML enforcement for ${TOKEN}"}`, {
          status: 403,
          headers: {
            "content-type": "application/json",
            "x-github-sso": "required; url=https://acme.ghe.com/orgs/acme/sso",
          },
        }),
      ),
    );
    const ssoError = (await sso.getPullRequest(PR).catch((e: unknown) => e)) as GitHubError;
    expect(ssoError.message).toBe(
      "acme.ghe.com: token not authorised for SAML SSO (authorise it under Settings → Tokens → Configure SSO)",
    );
    expect(ssoError.cause).toBe("sso");
  });

  it("tells rate limits and SSO refusals apart from plain denials", async () => {
    const refusal = (status: number, headers: Record<string, string>) =>
      createGitHubClient(GHE, () =>
        Promise.resolve(
          new Response(JSON.stringify({ message: "refused" }), {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
        ),
      )
        .getPullRequest(PR)
        .catch((e: unknown) => e as GitHubError);

    expect((await refusal(403, { "x-ratelimit-remaining": "0" })).cause).toBe("rate-limited");
    expect((await refusal(403, { "retry-after": "60" })).cause).toBe("rate-limited");
    expect((await refusal(429, { "retry-after": "60" })).cause).toBe("rate-limited");
    expect((await refusal(403, { "x-github-sso": "required; url=x" })).cause).toBe("sso");
    expect((await refusal(403, {})).cause).toBeUndefined();
    expect((await refusal(404, {})).cause).toBeUndefined();
    expect((await refusal(401, {})).cause).toBeUndefined();
  });
});

describe("CI client", () => {
  const SHA = "9f1c2d3e4b5a69788796a5b4c3d2e1f009182736";
  const COMMIT = { owner: "acme", repo: "shop", ref: SHA };
  const RUN_ID = 28110002;
  const runsFixture = JSON.parse(fixtureText("check-runs.json")) as { check_runs: unknown[] };

  it("lists the latest check run of each check on the commit", async () => {
    // Octokit's pagination reads the response URL, which fetch sets.
    const fetchImpl = vi.fn<typeof fetch>((input) =>
      Promise.resolve(
        Object.defineProperty(json(fixtureText("check-runs.json")), "url", {
          value: String(input),
        }),
      ),
    );
    const runs = await createGitHubClient(GHE, fetchImpl).listCheckRuns(COMMIT);
    expect(runs).toEqual(runsFixture.check_runs);
    expect(runs.map((r) => r.name)).toEqual([
      "build",
      "test",
      "deploy-preview",
      "sonar-quality-gate",
      "lint",
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(url.origin + url.pathname).toBe(
      `https://api.acme.ghe.com/repos/acme/shop/commits/${SHA}/check-runs`,
    );
    expect(url.searchParams.get("filter")).toBe("latest");
  });

  it("reads the combined status of the commit", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(json(fixtureText("combined-status.json"))),
    );
    const combined = await createGitHubClient(GHE, fetchImpl).getCombinedStatus(COMMIT);
    expect(combined.state).toBe("failure");
    expect(combined.statuses.map((s) => s.context)).toEqual(["ci/jenkins", "codecov/patch"]);
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(url.origin + url.pathname).toBe(
      `https://api.acme.ghe.com/repos/acme/shop/commits/${SHA}/status`,
    );
  });

  it("reads one check run by id", async () => {
    const run = runsFixture.check_runs[1];
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(json(JSON.stringify(run))));
    const result = await createGitHubClient(GHE, fetchImpl).getCheckRun({
      owner: "acme",
      repo: "shop",
      id: RUN_ID,
    });
    expect(result).toEqual(run);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      `https://api.acme.ghe.com/repos/acme/shop/check-runs/${RUN_ID}`,
    );
  });

  it("downloads a job log through the redirect, without the token on the log host", async () => {
    const LOG_URL = "https://logs.example.test/job/5?sig=x";
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      const url = new URL(String(input));
      if (url.host === "logs.example.test") {
        return Promise.resolve(new Response(fixtureText("job-log.txt")));
      }
      return Promise.resolve(new Response(null, { status: 302, headers: { location: LOG_URL } }));
    });
    const log = await createGitHubClient(GHE, fetchImpl).getJobLogs({
      owner: "acme",
      repo: "shop",
      jobId: 5,
    });
    expect(log).toBe(fixtureText("job-log.txt"));
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const [apiUrl, apiInit] = fetchImpl.mock.calls[0]!;
    expect(String(apiUrl)).toBe("https://api.acme.ghe.com/repos/acme/shop/actions/jobs/5/logs");
    expect(apiInit?.redirect).toBe("manual");
    expect(new Headers(apiInit?.headers).get("authorization")).toBe(`token ${TOKEN}`);

    const [logUrl, logInit] = fetchImpl.mock.calls[1]!;
    expect(String(logUrl)).toBe(LOG_URL);
    expect(new Headers(logInit?.headers).get("authorization")).toBeNull();
  });

  it("rejects when the log download fails", async () => {
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      const url = new URL(String(input));
      if (url.host === "logs.example.test") {
        return Promise.resolve(new Response("expired", { status: 403 }));
      }
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: "https://logs.example.test/job/5?sig=old" },
        }),
      );
    });
    const error = await createGitHubClient(GHE, fetchImpl)
      .getJobLogs({ owner: "acme", repo: "shop", jobId: 5 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(403);
    expect((error as GitHubError).message).toBe("acme.ghe.com: log download failed (403)");
  });
});

describe("review requests search", () => {
  const node = (number: number, patch: Record<string, unknown> = {}) => ({
    url: `https://acme.ghe.com/acme/shop/pull/${number}`,
    number,
    title: `PR ${number}`,
    updatedAt: "2026-10-01T10:00:00Z",
    isDraft: false,
    reviewDecision: "REVIEW_REQUIRED",
    author: { login: "kari" },
    repository: { name: "shop", owner: { login: "acme" } },
    ...patch,
  });
  const answering = (body: unknown) =>
    vi.fn<typeof fetch>(() => Promise.resolve(json(JSON.stringify(body))));

  it("posts one search to the host's GraphQL endpoint", async () => {
    const empty = { data: { search: { nodes: [] } } };
    const github = answering(empty);
    await createGitHubClient(
      { baseUrl: "https://github.com", token: TOKEN },
      github,
    ).searchReviewRequests();
    const [url, init] = github.mock.calls[0]!;
    expect(String(url)).toBe("https://api.github.com/graphql");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(`token ${TOKEN}`);
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: { search: string };
    };
    expect(query).toContain("search(type: ISSUE");
    expect(variables.search).toContain("review-requested:@me");
    expect(variables.search).toContain("-review:approved");
    expect(variables.search).toContain("draft:false");

    const ghe = answering(empty);
    await createGitHubClient(GHE, ghe).searchReviewRequests();
    expect(String(ghe.mock.calls[0]![0])).toBe("https://api.acme.ghe.com/graphql");
    expect(new Headers(ghe.mock.calls[0]![1]?.headers).get("authorization")).toBe(`token ${TOKEN}`);

    const server = answering(empty);
    await createGitHubClient(
      { baseUrl: "https://git.acme.test", token: TOKEN },
      server,
    ).searchReviewRequests();
    expect(String(server.mock.calls[0]![0])).toBe("https://git.acme.test/api/graphql");
  });

  it("maps pull requests and drops approved and draft ones", async () => {
    const github = answering({
      data: {
        search: {
          nodes: [
            node(1),
            node(2, { reviewDecision: "CHANGES_REQUESTED", author: null }),
            node(3, { reviewDecision: null }),
            node(4, { reviewDecision: "APPROVED" }),
            node(5, { isDraft: true }),
            {},
          ],
        },
      },
    });
    const rows = await createGitHubClient(GHE, github).searchReviewRequests();
    expect(rows).toEqual([
      {
        host: "acme.ghe.com",
        owner: "acme",
        repo: "shop",
        number: 1,
        title: "PR 1",
        url: "https://acme.ghe.com/acme/shop/pull/1",
        author: "kari",
        updatedAt: "2026-10-01T10:00:00Z",
        reviewDecision: "review-required",
      },
      expect.objectContaining({ number: 2, author: null, reviewDecision: "changes-requested" }),
      expect.objectContaining({ number: 3, reviewDecision: null }),
    ]);
  });

  it("reports GraphQL errors with the host and without the token", async () => {
    const github = answering({
      data: null,
      errors: [{ type: "FORBIDDEN", message: `SAML SSO enforced for ${TOKEN}` }],
    });
    const error = await createGitHubClient(GHE, github)
      .searchReviewRequests()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).message).toMatch(/^acme\.ghe\.com: SAML SSO enforced/);
    expect((error as GitHubError).message).not.toContain(TOKEN);
  });
});

describe("authored pull requests search", () => {
  const person = (login: string) => ({ __typename: "User", login });
  const node = (number: number, patch: Record<string, unknown> = {}) => ({
    url: `https://acme.ghe.com/acme/shop/pull/${number}`,
    number,
    title: `PR ${number}`,
    updatedAt: "2026-10-01T10:00:00Z",
    isDraft: false,
    reviewDecision: "REVIEW_REQUIRED",
    headRefOid: `sha${number}`,
    author: { login: "me" },
    repository: { name: "shop", owner: { login: "acme" } },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    comments: { nodes: [] },
    reviews: { nodes: [] },
    ...patch,
  });
  const answering = (body: unknown) =>
    vi.fn<typeof fetch>(() => Promise.resolve(json(JSON.stringify(body))));
  const searching = (nodes: unknown[]) => answering({ data: { search: { nodes } } });

  it("searches the user's open PRs on the host's GraphQL endpoint", async () => {
    const github = searching([]);
    await createGitHubClient(
      { baseUrl: "https://github.com", token: TOKEN },
      github,
    ).searchAuthoredPullRequests();
    const [url, init] = github.mock.calls[0]!;
    expect(String(url)).toBe("https://api.github.com/graphql");
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: { search: string };
    };
    expect(query).toContain("statusCheckRollup");
    expect(query).toContain("latestOpinionatedReviews(first: 20, writersOnly: true)");
    expect(variables.search).toContain("author:@me");
    expect(variables.search).toContain("is:open");
    expect(variables.search).not.toContain("draft:false");

    const ghe = searching([]);
    await createGitHubClient(GHE, ghe).searchAuthoredPullRequests();
    expect(String(ghe.mock.calls[0]![0])).toBe("https://api.acme.ghe.com/graphql");
  });

  it("keeps drafts and approved PRs and maps decisions and checks", async () => {
    const rollup = (state: string | null) => ({
      commits: { nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }] },
    });
    const rows = await createGitHubClient(
      GHE,
      searching([
        node(1),
        node(2, { reviewDecision: "APPROVED", ...rollup("FAILURE") }),
        node(3, { isDraft: true, reviewDecision: null, ...rollup("PENDING") }),
        node(4, { reviewDecision: "CHANGES_REQUESTED", ...rollup("ERROR") }),
        node(5, rollup("EXPECTED")),
        node(6, rollup(null)),
        node(7, { commits: null }),
        {},
      ]),
    ).searchAuthoredPullRequests();
    expect(rows[0]).toEqual({
      host: "acme.ghe.com",
      owner: "acme",
      repo: "shop",
      number: 1,
      title: "PR 1",
      url: "https://acme.ghe.com/acme/shop/pull/1",
      updatedAt: "2026-10-01T10:00:00Z",
      draft: false,
      reviewDecision: "review-required",
      reviewers: [],
      checks: "passed",
      activityAt: null,
      headSha: "sha1",
    });
    expect(rows.map((r) => [r.number, r.draft, r.reviewDecision, r.checks])).toEqual([
      [1, false, "review-required", "passed"],
      [2, false, "approved", "failed"],
      [3, true, null, "pending"],
      [4, false, "changes-requested", "failed"],
      [5, false, "review-required", "pending"],
      [6, false, "review-required", null],
      [7, false, "review-required", null],
    ]);
  });

  it("lists approvals and change requests, by name or login", async () => {
    const rows = await createGitHubClient(
      GHE,
      searching([
        node(1, {
          reviewDecision: "APPROVED",
          latestOpinionatedReviews: {
            nodes: [
              { state: "APPROVED", author: { login: "kari", name: "Kari Nordmann" } },
              { state: "APPROVED", author: { login: "bot" } },
              { state: "CHANGES_REQUESTED", author: { login: "ola", name: null } },
              { state: "DISMISSED", author: { login: "per", name: "Per" } },
              { state: "COMMENTED", author: { login: "liv", name: "Liv" } },
              { state: "APPROVED", author: null },
              null,
            ],
          },
        }),
        node(2, { latestOpinionatedReviews: null }),
      ]),
    ).searchAuthoredPullRequests();
    expect(rows.map((r) => r.reviewers)).toEqual([
      [
        { login: "kari", name: "Kari Nordmann", state: "approved" },
        { login: "bot", name: null, state: "approved" },
        { login: "ola", name: null, state: "changes-requested" },
      ],
      [],
    ]);
  });

  it("takes the newest comment or review by someone else, skipping self and bots", async () => {
    const rows = await createGitHubClient(
      GHE,
      searching([
        node(1, {
          comments: {
            nodes: [
              { createdAt: "2026-10-02T10:00:00Z", author: person("kari") },
              { createdAt: "2026-10-05T10:00:00Z", author: person("me") },
              { createdAt: "2026-10-06T10:00:00Z", author: { __typename: "Bot", login: "ci" } },
            ],
          },
          reviews: {
            nodes: [
              { submittedAt: "2026-10-03T10:00:00Z", author: person("ola") },
              { submittedAt: null, author: person("ola") },
            ],
          },
        }),
        node(2, {
          comments: { nodes: [{ createdAt: "2026-10-04T10:00:00Z", author: null }] },
        }),
        node(3, {
          comments: { nodes: [{ createdAt: "2026-10-04T10:00:00Z", author: person("me") }] },
          reviews: {
            nodes: [
              { submittedAt: "2026-10-05T10:00:00Z", author: { __typename: "Bot", login: "x" } },
            ],
          },
        }),
      ]),
    ).searchAuthoredPullRequests();
    expect(rows.map((r) => r.activityAt)).toEqual([
      "2026-10-03T10:00:00Z",
      "2026-10-04T10:00:00Z",
      null,
    ]);
  });
});

describe("pull request status and merge", () => {
  const answering = (body: unknown, status = 200) =>
    vi.fn<typeof fetch>(() => Promise.resolve(json(JSON.stringify(body), status)));
  const status = (pullRequest: unknown) => answering({ data: { repository: { pullRequest } } });

  it("maps the review decision and mergeability", async () => {
    const read = (pullRequest: unknown) =>
      createGitHubClient(GHE, status(pullRequest)).getPullRequestStatus(PR);
    expect(await read({ reviewDecision: "APPROVED", mergeable: "MERGEABLE" })).toEqual({
      reviewDecision: "approved",
      mergeable: true,
      reviewers: [],
    });
    expect(await read({ reviewDecision: "CHANGES_REQUESTED", mergeable: "CONFLICTING" })).toEqual({
      reviewDecision: "changes-requested",
      mergeable: false,
      reviewers: [],
    });
    expect(await read({ reviewDecision: null, mergeable: "UNKNOWN" })).toEqual({
      reviewDecision: null,
      mergeable: null,
      reviewers: [],
    });
    expect(await read({ reviewDecision: "REVIEW_REQUIRED", mergeable: "UNKNOWN" })).toEqual({
      reviewDecision: "review-required",
      mergeable: null,
      reviewers: [],
    });
  });

  it("names who approved or asked for changes", async () => {
    const github = status({
      reviewDecision: "CHANGES_REQUESTED",
      mergeable: "MERGEABLE",
      latestOpinionatedReviews: {
        nodes: [
          { state: "APPROVED", author: { login: "kari", name: "Kari Nordmann" } },
          { state: "CHANGES_REQUESTED", author: { login: "ola", name: "" } },
        ],
      },
    });
    const result = await createGitHubClient(GHE, github).getPullRequestStatus(PR);
    expect(result.reviewers).toEqual([
      { login: "kari", name: "Kari Nordmann", state: "approved" },
      { login: "ola", name: null, state: "changes-requested" },
    ]);
    const { query } = JSON.parse(String(github.mock.calls[0]![1]?.body)) as { query: string };
    expect(query).toContain("latestOpinionatedReviews");
  });

  it("asks for the PR by owner, name and number", async () => {
    const github = status({ reviewDecision: null, mergeable: "MERGEABLE" });
    await createGitHubClient(GHE, github).getPullRequestStatus(PR);
    const { variables } = JSON.parse(String(github.mock.calls[0]![1]?.body)) as {
      variables: Record<string, unknown>;
    };
    expect(variables).toMatchObject({ owner: "acme", name: "shop", number: 42 });
  });

  it("merges with the method, only at the given head", async () => {
    const github = answering({
      sha: "m1",
      merged: true,
      message: "Pull Request successfully merged",
    });
    const result = await createGitHubClient(GHE, github).mergePullRequest(PR, {
      method: "squash",
      sha: "h1",
    });
    expect(result).toEqual({ sha: "m1", merged: true });
    const [input, init] = github.mock.calls[0]!;
    expect(new URL(String(input)).pathname).toBe("/repos/acme/shop/pulls/42/merge");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ merge_method: "squash", sha: "h1" });
  });

  it("surfaces GitHub's refusal as a GitHubError with its message", async () => {
    const refused = await createGitHubClient(
      GHE,
      answering({ message: "Squash merges are not allowed on this repository." }, 405),
    )
      .mergePullRequest(PR, { method: "squash", sha: "h1" })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(GitHubError);
    expect((refused as GitHubError).status).toBe(405);
    expect((refused as GitHubError).message).toBe(
      "acme.ghe.com: Squash merges are not allowed on this repository.",
    );

    const moved = await createGitHubClient(
      GHE,
      answering({ message: "Head branch was modified. Review and try the merge again." }, 409),
    )
      .mergePullRequest(PR, { method: "merge", sha: "h1" })
      .catch((e: unknown) => e);
    expect((moved as GitHubError).status).toBe(409);
    expect((moved as GitHubError).message).toContain("Head branch was modified");
  });
});

describe("assigned issues search", () => {
  const node = (number: number, patch: Record<string, unknown> = {}) => ({
    url: `https://acme.ghe.com/acme/shop/issues/${number}`,
    number,
    title: `Issue ${number}`,
    updatedAt: "2026-10-01T10:00:00Z",
    author: { login: "kari" },
    repository: { name: "shop", owner: { login: "acme" } },
    ...patch,
  });
  const answering = (body: unknown) =>
    vi.fn<typeof fetch>(() => Promise.resolve(json(JSON.stringify(body))));

  it("posts one search to the host's GraphQL endpoint", async () => {
    const empty = { data: { search: { nodes: [] } } };
    const github = answering(empty);
    await createGitHubClient(
      { baseUrl: "https://github.com", token: TOKEN },
      github,
    ).searchAssignedIssues();
    const [url, init] = github.mock.calls[0]!;
    expect(String(url)).toBe("https://api.github.com/graphql");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(`token ${TOKEN}`);
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: { search: string };
    };
    expect(query).toContain("search(type: ISSUE");
    expect(query).toContain("... on Issue");
    expect(variables.search).toContain("is:issue");
    expect(variables.search).toContain("is:open");
    expect(variables.search).toContain("assignee:@me");

    const ghe = answering(empty);
    await createGitHubClient(GHE, ghe).searchAssignedIssues();
    expect(String(ghe.mock.calls[0]![0])).toBe("https://api.acme.ghe.com/graphql");
    expect(new Headers(ghe.mock.calls[0]![1]?.headers).get("authorization")).toBe(`token ${TOKEN}`);

    const server = answering(empty);
    await createGitHubClient(
      { baseUrl: "https://git.acme.test", token: TOKEN },
      server,
    ).searchAssignedIssues();
    expect(String(server.mock.calls[0]![0])).toBe("https://git.acme.test/api/graphql");
  });

  it("maps issues and drops empty nodes", async () => {
    const github = answering({
      data: { search: { nodes: [node(1), node(2, { author: null }), {}] } },
    });
    const rows = await createGitHubClient(GHE, github).searchAssignedIssues();
    expect(rows).toEqual([
      {
        host: "acme.ghe.com",
        owner: "acme",
        repo: "shop",
        number: 1,
        title: "Issue 1",
        url: "https://acme.ghe.com/acme/shop/issues/1",
        author: "kari",
        updatedAt: "2026-10-01T10:00:00Z",
      },
      expect.objectContaining({ number: 2, author: null }),
    ]);
  });

  it("reports GraphQL errors with the host and without the token", async () => {
    const github = answering({
      data: null,
      errors: [{ type: "FORBIDDEN", message: `SAML SSO enforced for ${TOKEN}` }],
    });
    const error = await createGitHubClient(GHE, github)
      .searchAssignedIssues()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).message).toMatch(/^acme\.ghe\.com: SAML SSO enforced/);
    expect((error as GitHubError).message).not.toContain(TOKEN);
  });
});

describe("repository issues search", () => {
  const node = (number: number, patch: Record<string, unknown> = {}) => ({
    url: `https://acme.ghe.com/acme/shop/issues/${number}`,
    number,
    title: `Issue ${number}`,
    updatedAt: "2026-10-01T10:00:00Z",
    author: { login: "kari" },
    repository: { name: "shop", owner: { login: "acme" } },
    assignees: { nodes: [{ login: "ola" }, { login: "kari" }] },
    labels: { nodes: [{ name: "bug" }, null, { name: "ui" }] },
    bodyText: "Steps:\n\n  open the cart",
    ...patch,
  });
  const answering = (body: unknown) =>
    vi.fn<typeof fetch>(() => Promise.resolve(json(JSON.stringify(body))));

  it("posts one search for the repository's open issues, most recently updated first", async () => {
    const github = answering({ data: { search: { nodes: [] } } });
    await createGitHubClient(GHE, github).searchRepoIssues({ owner: "acme", repo: "shop" });
    expect(github).toHaveBeenCalledTimes(1);
    const [url, init] = github.mock.calls[0]!;
    expect(String(url)).toBe("https://api.acme.ghe.com/graphql");
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: { search: string };
    };
    expect(query).toContain("assignees(first: 10)");
    expect(query).toContain("labels(first: 10)");
    expect(query).toContain("bodyText");
    expect(variables.search).toBe(
      "repo:acme/shop is:issue is:open archived:false sort:updated-desc",
    );
  });

  it("maps issues with their assignees and drops empty nodes", async () => {
    const github = answering({
      data: {
        search: {
          nodes: [
            node(1),
            node(2, { assignees: { nodes: [] } }),
            node(3, { assignees: null }),
            node(4, { labels: null, bodyText: null }),
            {},
          ],
        },
      },
    });
    const rows = await createGitHubClient(GHE, github).searchRepoIssues({
      owner: "acme",
      repo: "shop",
    });
    expect(rows).toEqual([
      {
        host: "acme.ghe.com",
        owner: "acme",
        repo: "shop",
        number: 1,
        title: "Issue 1",
        url: "https://acme.ghe.com/acme/shop/issues/1",
        author: "kari",
        updatedAt: "2026-10-01T10:00:00Z",
        assignees: ["ola", "kari"],
        labels: ["bug", "ui"],
        excerpt: "Steps: open the cart",
      },
      expect.objectContaining({ number: 2, assignees: [] }),
      expect.objectContaining({ number: 3, assignees: [] }),
      expect.objectContaining({ number: 4, labels: [], excerpt: "" }),
    ]);
  });

  it("reports GraphQL errors with the host and without the token", async () => {
    const github = answering({
      data: null,
      errors: [{ type: "FORBIDDEN", message: `SAML SSO enforced for ${TOKEN}` }],
    });
    const error = await createGitHubClient(GHE, github)
      .searchRepoIssues({ owner: "acme", repo: "shop" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).message).toMatch(/^acme\.ghe\.com: SAML SSO enforced/);
    expect((error as GitHubError).message).not.toContain(TOKEN);
  });
});

describe("assignToViewer", () => {
  it("assigns the issue to the token's user", async () => {
    const fetchImpl = vi.fn<typeof fetch>((input) =>
      Promise.resolve(
        new URL(String(input)).pathname === "/user"
          ? json('{"login":"kari"}')
          : json('{"number":7,"assignees":[{"login":"kari"}]}', 201),
      ),
    );
    const result = await createGitHubClient(GHE, fetchImpl).assignToViewer(ISSUE);
    expect(result).toEqual({ login: "kari" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [userUrl, userInit] = fetchImpl.mock.calls[0]!;
    expect(String(userUrl)).toBe("https://api.acme.ghe.com/user");
    expect(userInit?.method).toBe("GET");
    const [url, init] = fetchImpl.mock.calls[1]!;
    expect(String(url)).toBe("https://api.acme.ghe.com/repos/acme/shop/issues/7/assignees");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ assignees: ["kari"] });
  });

  it("reports a refusal without the token", async () => {
    const fetchImpl = vi.fn<typeof fetch>((input) =>
      Promise.resolve(
        new URL(String(input)).pathname === "/user"
          ? json('{"login":"kari"}')
          : json(`{"message":"Resource not accessible by ${TOKEN}"}`, 403),
      ),
    );
    const error = await createGitHubClient(GHE, fetchImpl)
      .assignToViewer(ISSUE)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(403);
    expect((error as GitHubError).message).toMatch(/^acme\.ghe\.com: access denied/);
    expect((error as GitHubError).message).not.toContain(TOKEN);
  });
});

const finding = (patch: Partial<ReviewFinding>): ReviewFinding => ({
  severity: "Medium",
  tags: [],
  file: null,
  lineStart: null,
  lineEnd: null,
  title: "Finding",
  explanation: "Explanation.",
  suggestedFix: null,
  ...patch,
});

describe("review payloads", () => {
  it("maps the diff's new-side lines per file and hunk", () => {
    const lines = commentableLines(DIFF);
    expect([...lines.get("src/export/csv.ts")!.keys()]).toEqual([10, 11, 12, 13, 14, 15, 16]);
    expect([...lines.get("src/invoices/totals.ts")!.keys()]).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it("builds inline comments for findings on the diff and lists the rest in the body", () => {
    const payload = buildReviewPayload(
      [
        finding({
          severity: "High",
          tags: ["correctness", "data"],
          file: "src/export/csv.ts",
          lineStart: 13,
          lineEnd: 13,
          title: "toFixed rounds differently from round()",
          explanation: "`toFixed` uses binary floating point and can round 1.005 down.",
          suggestedFix: "Format the already rounded total with `round(total, 2).toFixed(2)`.",
        }),
        finding({
          file: "./src/invoices/totals.ts",
          lineStart: 4,
          lineEnd: 7,
          title: "Inline the temporary",
          explanation: "`total` is returned straight away.",
          tags: ["code-quality"],
        }),
        finding({
          severity: "Low",
          file: "src/invoices/totals.ts",
          lineStart: 40,
          lineEnd: 42,
          title: "vatOf ignores reduced rates",
          explanation: "Outside this change, but related.",
        }),
        finding({
          severity: "Low",
          title: "No changelog entry",
          explanation: "Billing changes are listed in CHANGELOG.md.",
        }),
      ],
      {
        diff: DIFF,
        commitId: "9f1c2d3e4b5a69788796a5b4c3d2e1f009182736",
        summary: "Reviewed by blackwall.",
      },
    );
    expect(payload).toEqual({
      commit_id: "9f1c2d3e4b5a69788796a5b4c3d2e1f009182736",
      event: "COMMENT",
      body: [
        "Reviewed by blackwall.",
        "",
        "Findings outside the diff:",
        "",
        "- **[Low] vatOf ignores reduced rates** (`src/invoices/totals.ts:40-42`): Outside this change, but related.",
        "- **[Low] No changelog entry**: Billing changes are listed in CHANGELOG.md.",
      ].join("\n"),
      comments: [
        {
          path: "src/export/csv.ts",
          line: 13,
          side: "RIGHT",
          body: [
            "**[High] toFixed rounds differently from round()**",
            "",
            "`toFixed` uses binary floating point and can round 1.005 down.",
            "",
            "**Suggested fix:** Format the already rounded total with `round(total, 2).toFixed(2)`.",
            "",
            "`correctness` `data`",
          ].join("\n"),
        },
        {
          path: "src/invoices/totals.ts",
          line: 7,
          side: "RIGHT",
          start_line: 4,
          start_side: "RIGHT",
          body: [
            "**[Medium] Inline the temporary**",
            "",
            "`total` is returned straight away.",
            "",
            "`code-quality`",
          ].join("\n"),
        },
      ],
    });
  });

  it("posts the user's own comments behind their severity, inline or in the body", () => {
    const mine = { stepId: null, reviewerAgentId: null };
    const findings = [
      {
        ...finding({
          severity: "medium",
          file: "src/invoices/totals.ts",
          lineStart: 2,
          lineEnd: 5,
          title: "Why the rename?",
          explanation: "  Why the rename?\nThe old name matched the API.  ",
        }),
        ...mine,
      },
      {
        ...finding({
          severity: "low",
          file: "src/invoices/totals.ts",
          lineStart: 40,
          lineEnd: 42,
          title: "Missed spot",
          explanation: "This needs the same change.",
        }),
        ...mine,
      },
      {
        ...finding({ severity: "high", title: "No location", explanation: "General note." }),
        ...mine,
      },
      {
        ...finding({ file: "src/invoices/totals.ts", lineStart: 4, title: "A reviewer's" }),
        stepId: "step-1",
        reviewerAgentId: "agent-1",
      },
    ];
    const payload = buildReviewPayload(findings, { diff: DIFF });
    expect(payload.body).toBe(
      [
        "Findings outside the diff:",
        "",
        "- **[low]** (`src/invoices/totals.ts:40-42`): This needs the same change. — _posted by an actual human being_",
        "- **[high]**: General note. — _posted by an actual human being_",
      ].join("\n"),
    );
    expect(payload.comments).toEqual([
      {
        path: "src/invoices/totals.ts",
        line: 5,
        side: "RIGHT",
        start_line: 2,
        start_side: "RIGHT",
        body: "**[medium]** Why the rename?\nThe old name matched the API.",
      },
      {
        path: "src/invoices/totals.ts",
        line: 4,
        side: "RIGHT",
        body: "**[Medium] A reviewer's**\n\nExplanation.",
      },
    ]);

    // Only the user's own inline comments are signed.
    const signUserComment = vi.fn(signHumanComment);
    const signed = buildReviewPayload(findings, { diff: DIFF, signUserComment });
    expect(signUserComment).toHaveBeenCalledTimes(1);
    expect(signUserComment).toHaveBeenCalledWith(
      "**[medium]** Why the rename?\nThe old name matched the API.",
    );
    expect(signed.comments.map((c) => c.body)).toEqual([
      `**[medium]** Why the rename?\nThe old name matched the API.\n\n---\n${HUMAN_COMMENT_SIGNATURE}`,
      "**[Medium] A reviewer's**\n\nExplanation.",
    ]);
    expect(signed.body).toBe(payload.body);
  });

  it("indents multi-line general findings so fences stay inside their bullet", () => {
    const explanation = "Two writers race.\n\n```mermaid\nflowchart LR\n  a --> b\n```\n";
    const reviewer = finding({ severity: "critical", title: "Race", explanation });
    const mine = {
      ...finding({ severity: "high", title: "Mine", explanation }),
      stepId: null,
      reviewerAgentId: null,
    };
    const payload = buildReviewPayload([reviewer, mine], { diff: DIFF });
    expect(payload.body).toBe(
      [
        "Findings:",
        "",
        "- **[critical] Race**: Two writers race.",
        "",
        "  ```mermaid",
        "  flowchart LR",
        "    a --> b",
        "  ```",
        "- **[high]**: Two writers race.",
        "",
        "  ```mermaid",
        "  flowchart LR",
        "    a --> b",
        "  ```",
        "",
        "  _posted by an actual human being_",
      ].join("\n"),
    );
  });

  it("posts the payload as a review", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(json('{"id":77,"html_url":"https://acme.ghe.com/acme/shop/pull/42"}')),
    );
    const payload = buildReviewPayload([], { diff: DIFF });
    expect(payload).toEqual({ event: "COMMENT", body: "No findings.", comments: [] });
    const posted = await createGitHubClient(GHE, fetchImpl).createReview(PR, payload);
    expect(posted.id).toBe(77);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://api.acme.ghe.com/repos/acme/shop/pulls/42/reviews");
    expect(JSON.parse(String(init?.body))).toEqual(payload);
  });
});

describe("signComment", () => {
  it("appends the signature below a rule", () => {
    expect(signComment("Summary")).toBe(`Summary\n\n---\n${COMMENT_SIGNATURE}`);
    expect(COMMENT_SIGNATURE).toBe("_Posted from blackwall_");
  });

  it("trims trailing whitespace first", () => {
    expect(signComment("Summary\n\n  \n")).toBe(`Summary\n\n---\n${COMMENT_SIGNATURE}`);
  });

  it("does not sign a body twice", () => {
    const signed = signComment("Summary");
    expect(signComment(signed)).toBe(signed);
    expect(signComment(`${signed}\n`)).toBe(signed);
  });

  it("signs an empty body", () => {
    expect(signComment("  ")).toBe(`---\n${COMMENT_SIGNATURE}`);
  });
});

describe("signHumanComment", () => {
  it("appends the human signature below a rule", () => {
    expect(signHumanComment("Rename this.")).toBe(
      `Rename this.\n\n---\n${HUMAN_COMMENT_SIGNATURE}`,
    );
    expect(HUMAN_COMMENT_SIGNATURE).toBe("_Posted by an actual human being from blackwall_");
    expect(HUMAN_COMMENT_SIGNATURE.endsWith(COMMENT_SIGNATURE)).toBe(false);
  });

  it("trims trailing whitespace first", () => {
    expect(signHumanComment("Rename this.\n\n  \n")).toBe(
      `Rename this.\n\n---\n${HUMAN_COMMENT_SIGNATURE}`,
    );
  });

  it("does not sign a body twice", () => {
    const signed = signHumanComment("Rename this.");
    expect(signHumanComment(signed)).toBe(signed);
    expect(signHumanComment(`${signed}\n`)).toBe(signed);
  });

  it("signs an empty body", () => {
    expect(signHumanComment("  ")).toBe(`---\n${HUMAN_COMMENT_SIGNATURE}`);
  });
});

describe("repo rename", () => {
  it("renames with a PATCH of the repo's name", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(json('{"name":"store","full_name":"acme/store"}')),
    );
    await createGitHubClient(GHE, fetchImpl).renameRepo({ owner: "acme", repo: "shop" }, "store");
    const [input, init] = fetchImpl.mock.calls[0]!;
    expect(new URL(String(input)).pathname).toBe("/repos/acme/shop");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ name: "store" });
  });

  it("turns a refusal into a GitHubError", async () => {
    const client = createGitHubClient(GHE, () =>
      Promise.resolve(json('{"message":"Must have admin rights to Repository."}', 403)),
    );
    const error = await client
      .renameRepo({ owner: "acme", repo: "shop" }, "store")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(403);
  });

  it("reads the current name, following the redirect of a renamed repo", async () => {
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      // fetch follows GitHub's 301 to /repositories/:id and answers with the target.
      expect(init?.redirect).not.toBe("manual");
      return Promise.resolve(json('{"id":1,"name":"store","full_name":"acme/store"}'));
    });
    const client = createGitHubClient(GHE, fetchImpl);
    expect(await client.getRepo({ owner: "acme", repo: "shop" })).toEqual({
      name: "store",
      fullName: "acme/store",
    });
    expect(new URL(String(fetchImpl.mock.calls[0]![0])).pathname).toBe("/repos/acme/shop");
  });

  it("reads the merge settings when GitHub sends them, and leaves them undefined when not", async () => {
    const withSettings = createGitHubClient(GHE, () =>
      Promise.resolve(
        json(
          '{"name":"shop","full_name":"acme/shop","allow_merge_commit":false,"allow_squash_merge":true,"allow_rebase_merge":false}',
        ),
      ),
    );
    expect(await withSettings.getRepo({ owner: "acme", repo: "shop" })).toMatchObject({
      allowMergeCommit: false,
      allowSquashMerge: true,
      allowRebaseMerge: false,
    });

    const without = createGitHubClient(GHE, () =>
      Promise.resolve(json('{"name":"shop","full_name":"acme/shop"}')),
    );
    const repo = await without.getRepo({ owner: "acme", repo: "shop" });
    expect(repo.allowMergeCommit).toBeUndefined();
    expect(repo.allowSquashMerge).toBeUndefined();
    expect(repo.allowRebaseMerge).toBeUndefined();
  });
});
