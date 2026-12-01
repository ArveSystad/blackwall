import {
  CiRateLimitedError,
  MissingCredentialError,
  RepoRenameStepError,
  branchForTask,
  connectionHost,
  type CiReadResult,
  type CiTarget,
  type ConnectionService,
  type FollowUpIssueTarget,
  type OpenPullRequestAction,
  type OriginContextProvider,
  type PullRequestFeedback,
  type PullRequestMergeState,
  type RepoService,
} from "@blackwall/core";
import {
  assertNotPullRequest,
  buildReviewPayload,
  COMMENT_SIGNATURE,
  createGitHubClient,
  findPullRequestStack,
  findRepoForPullRequest,
  GitHubError,
  conversationOf,
  groupReviewThreads,
  informFromIssue,
  informFromPullRequest,
  issueLabels,
  parseIssueUrl,
  parsePullRequestUrl,
  parseRemoteSlug,
  pullRequestOwnedBy,
  readCheckLog,
  readCommitChecks,
  renderPullRequestComments,
  renderPullRequestStack,
  signComment,
  signHumanComment,
  type Fetch,
  type GitHubClient,
  type GitHubCredentials,
  type JiraCredentials,
  type PullRequestRef,
  type PullRequestStackMember,
} from "@blackwall/integrations";
import {
  JIRA_EMAIL_META,
  MERGE_METHODS,
  ciScopeHint,
  ciSsoHint,
  issueLookupInputSchema,
  mergePullRequestInputSchema,
  pullRequestLookupInputSchema,
  pullRequestStackLookupInputSchema,
  type AssignedIssues,
  type CiCheck,
  type Finding,
  type IssueLookup,
  type MergeMethod,
  type MergePullRequestResult,
  type MyPullRequestDetail,
  type MyPullRequests,
  type PullRequestComments,
  type PullRequestLookup,
  type PullRequestStackLookup,
  type Repo,
  type RepoIssues,
  type ReviewRequests,
  type Task,
} from "@blackwall/shared";
import { Hono } from "hono";
import type { TaskPipeline } from "./tasks.js";
import { badRequest, readJson } from "./validation.js";

type PrOrigin = Extract<Task["origin"], { kind: "github-pr" }>;
type IssueOrigin = Extract<Task["origin"], { kind: "github-issue" }>;

export interface GitHubOriginOptions {
  connections: Pick<ConnectionService, "list" | "credentialById" | "requireCredential">;
  fetch?: Fetch;
}

/**
 * PR and issue tasks' origin hooks for the pipeline: the PR head branch (or,
 * for an issue, a new `feature/<n>-<slug>` branch) for the worktree, the PR
 * (description, diff, review comments, plus the linked Jira issue when one is
 * named and a single Jira site is set up) or the issue as Inform context, and
 * the calls that post to GitHub/GHE. Without a stored connection id the
 * connection comes from the link's host.
 */
export function createGitHubOrigin({ connections, fetch: fetchImpl }: GitHubOriginOptions) {
  async function credentials(origin: PrOrigin | IssueOrigin): Promise<GitHubCredentials> {
    const { connection, token } = origin.connectionId
      ? await connections.credentialById(origin.connectionId)
      : await connections.requireCredential({ kind: "github", remote: origin.url });
    return { baseUrl: connection.baseUrl, token };
  }

  /** A client for the connection of a pushed commit's host. */
  async function ciClient({ host, owner, repo }: CiTarget): Promise<GitHubClient> {
    const { connection, token } = await connections.requireCredential({
      kind: "github",
      remote: `https://${host}/${owner}/${repo}.git`,
    });
    return createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
  }

  /** The only Jira site, for a key in the PR's branch or title; none when zero or several exist. */
  async function jiraCredentials(): Promise<JiraCredentials | undefined> {
    const jira = connections.list().filter((c) => c.kind === "jira" && c.hasToken);
    if (jira.length !== 1) return undefined;
    const { connection, token } = await connections.credentialById(jira[0]!.id);
    const email = connection.authMeta[JIRA_EMAIL_META];
    return email ? { baseUrl: connection.baseUrl, email, token } : undefined;
  }

  const prOrigin = (task: Task): PrOrigin | undefined =>
    task.origin.kind === "github-pr" ? task.origin : undefined;

  function requirePr(task: Task): PrOrigin {
    const origin = prOrigin(task);
    if (!origin) throw new Error(`Task ${task.id} has no pull request`);
    return origin;
  }

  const issueOrigin = (task: Task): IssueOrigin | undefined =>
    task.origin.kind === "github-issue" ? task.origin : undefined;

  /** The issue (description and comments) as Inform markdown. */
  async function issueContext(issue: IssueOrigin, signal?: AbortSignal): Promise<string> {
    const result = await informFromIssue(await credentials(issue), issue, {
      ...(signal ? { signal } : {}),
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    return result.markdown;
  }

  async function prClient(origin: PrOrigin | IssueOrigin) {
    return createGitHubClient(await credentials(origin), fetchImpl);
  }

  /** The issue's metadata; refuses a link that is really a pull request. */
  async function getIssue(origin: IssueOrigin) {
    const issue = await (await prClient(origin)).getIssue(origin);
    assertNotPullRequest(issue, origin);
    return issue;
  }

  /** A client for a repo's `origin` and its `owner/repo`; throws `MissingCredentialError` without a token. */
  async function remoteClient(remote: string) {
    const { connection, token } = await connections.requireCredential({ kind: "github", remote });
    const slug = parseRemoteSlug(remote);
    if (!slug) throw new RepoRenameStepError(`${remote} is not a GitHub repo`);
    const client = createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
    return { client, slug: { owner: slug.owner, repo: slug.repo } };
  }

  return {
    /** The repo's current name on GitHub, following the redirect of a renamed repo. */
    async currentName(remote: string): Promise<string> {
      const { client, slug } = await remoteClient(remote);
      try {
        return (await client.getRepo(slug)).name;
      } catch (error) {
        if (error instanceof GitHubError && error.status === 404) {
          throw new RepoRenameStepError(`${slug.owner}/${slug.repo} was not found on GitHub`);
        }
        throw new RepoRenameStepError(error instanceof Error ? error.message : String(error));
      }
    },

    /** Renames the repo on GitHub; refused without admin rights on it. */
    async renameRepo(remote: string, name: string): Promise<void> {
      const { client, slug } = await remoteClient(remote);
      try {
        await client.renameRepo(slug, name);
      } catch (error) {
        if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) {
          throw new RepoRenameStepError(
            `GitHub refused the rename; the token needs admin rights on ${slug.owner}/${slug.repo}`,
          );
        }
        throw new RepoRenameStepError(error instanceof Error ? error.message : String(error));
      }
    },

    /**
     * The PR's head branch (PRs from forks have no branch on `origin` to check
     * out), or an issue's new branch: `fix/<n>-<slug>` with a `bug` label,
     * `feature/<n>-<slug>` otherwise.
     */
    async branchFor(task: Task): Promise<string | undefined> {
      const issue = issueOrigin(task);
      if (issue) {
        const json = await getIssue(issue);
        return branchForTask({
          kind: "github-issue",
          number: issue.number,
          title: json.title || task.title,
          bug: issueLabels(json).some((l) => l.trim().toLowerCase() === "bug"),
        });
      }
      const origin = prOrigin(task);
      if (!origin) return undefined;
      const client = createGitHubClient(await credentials(origin), fetchImpl);
      const pr = await client.getPullRequest(origin);
      const headRepo = pr.head.repo?.full_name;
      if (headRepo && headRepo.toLowerCase() !== `${origin.owner}/${origin.repo}`.toLowerCase()) {
        throw new Error(
          `Pull request ${origin.owner}/${origin.repo}#${origin.number} comes from the fork ${headRepo}, which is not supported`,
        );
      }
      return pr.head.ref;
    },

    /**
     * The PR's base branch, where its diffs fork from: in a stack, the head
     * branch of the PR below. Undefined for other tasks.
     */
    async baseBranchFor(task: Task): Promise<string | undefined> {
      const origin = prOrigin(task);
      if (!origin) return undefined;
      return (await (await prClient(origin)).getPullRequest(origin)).base.ref;
    },

    /** The pull request's or issue's title, as a new task's title. */
    async titleFor(origin: Task["origin"]): Promise<string | undefined> {
      if (origin.kind === "github-issue") return (await getIssue(origin)).title;
      if (origin.kind !== "github-pr") return undefined;
      return (await (await prClient(origin)).getPullRequest(origin)).title;
    },

    originContext: (async (task, signal) => {
      const issue = issueOrigin(task);
      if (issue) return issueContext(issue, signal);
      const origin = prOrigin(task);
      if (!origin) return undefined;
      const jira = await jiraCredentials();
      const result = await informFromPullRequest(await credentials(origin), origin, {
        signal,
        ...(jira ? { jira } : {}),
        ...(task.worktreePath ? { worktreePath: task.worktreePath } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      return result.markdown;
    }) satisfies OriginContextProvider,

    /** A GitHub issue (description and comments) as Inform markdown, outside any task. */
    issueContext,

    /**
     * The open PRs of the stack the PR belongs to, bottom first (see
     * `findPullRequestStack`); undefined when it is not stacked.
     */
    async pullRequestStack(origin: PrOrigin): Promise<PullRequestStackMember[] | undefined> {
      const members = await findPullRequestStack(await prClient(origin), origin);
      return members.length >= 2 ? members : undefined;
    },

    /**
     * The other PRs of a PR task's stack and their diffs, for Code review,
     * found again on each call so it holds for older tasks too. Undefined for
     * other tasks and PRs that are not stacked.
     */
    stackContext: (async (task, signal) => {
      const origin = prOrigin(task);
      if (!origin) return undefined;
      const client = await prClient(origin);
      const members = await findPullRequestStack(client, origin, signal);
      if (members.length < 2) return undefined;
      const others = members.filter((m) => m.number !== origin.number);
      const diffs = await Promise.all(
        others.map(
          async (m) =>
            [
              m.number,
              await client.getPullRequestDiff({ ...origin, number: m.number }, signal),
            ] as const,
        ),
      );
      return renderPullRequestStack(members, origin.number, new Map(diffs));
    }) satisfies OriginContextProvider,

    /**
     * The inline review threads on a PR task's pull request, for the Diff
     * step-through; none for other tasks. A missing token or a GitHub failure
     * comes back as `error` instead of being thrown, so polling never opens
     * the token modal.
     */
    async pullRequestComments(task: Task): Promise<PullRequestComments> {
      const origin = prOrigin(task);
      if (!origin) return { threads: [], error: null };
      try {
        const reviewComments = await (await prClient(origin)).listReviewComments(origin);
        const threads = groupReviewThreads(reviewComments).map((t) => ({
          id: t.id,
          path: t.path,
          line: t.line,
          startLine: t.startLine,
          side: t.side,
          outdated: t.outdated,
          url: t.url,
          comments: t.comments.map((c) => ({
            id: c.id,
            author: c.author,
            body: c.body,
            createdAt: c.created ? new Date(c.created) : null,
          })),
        }));
        return { threads, error: null };
      } catch (error) {
        if (error instanceof MissingCredentialError) {
          return {
            threads: [],
            error: `No GitHub token for ${error.host}, so the PR's comments can't be shown.`,
          };
        }
        return { threads: [], error: error instanceof Error ? error.message : String(error) };
      }
    },

    /**
     * The comments already on a PR task's pull request (conversation, review
     * summaries and inline threads), for Code review, read again on each
     * visit. Undefined for other tasks and PRs without comments.
     */
    prCommentsContext: (async (task, signal) => {
      const origin = prOrigin(task);
      if (!origin) return undefined;
      const client = await prClient(origin);
      const [reviewComments, issueComments, reviews] = await Promise.all([
        client.listReviewComments(origin, signal),
        client.listIssueComments(origin, signal),
        client.listReviews(origin, signal),
      ]);
      const markdown = renderPullRequestComments({
        threads: groupReviewThreads(reviewComments).map((t) => ({
          path: t.path,
          line: t.line ?? t.originalLine,
          diffHunk: t.diffHunk,
          comments: t.comments,
        })),
        conversation: conversationOf(issueComments, reviews),
      });
      return markdown || undefined;
    }) satisfies OriginContextProvider,

    /**
     * The review threads (outdated ones too) and conversation on the pull
     * request at `url`, for Fetch comments and fix, each comment with a
     * permalink built from the PR link. Comments blackwall signed are left
     * out. Inline comments the user posted from blackwall end with
     * `HUMAN_COMMENT_SIGNATURE` instead, so they are kept on purpose: a person
     * wrote them. The user's comments that fell outside the diff are bullets
     * in a blackwall-signed review body, so they are dropped with that body.
     * A missing token throws {@link MissingCredentialError}: the user asked
     * for this, so the token modal may open.
     */
    async pullRequestFeedback(url: string, signal?: AbortSignal): Promise<PullRequestFeedback> {
      const ref = parsePullRequestUrl(url);
      if (!ref) throw new Error(`Not a pull request link: ${url}`);
      const { connection, token } = await connections.requireCredential({
        kind: "github",
        remote: url,
      });
      const client = createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
      const [reviewComments, issueComments, reviews] = await Promise.all([
        client.listReviewComments(ref, signal),
        client.listIssueComments(ref, signal),
        client.listReviews(ref, signal),
      ]);
      const signed = (body: string) => body.trimEnd().endsWith(COMMENT_SIGNATURE);
      const threads = groupReviewThreads(reviewComments)
        .map((t) => ({
          path: t.path,
          line: t.line,
          startLine: t.startLine,
          originalLine: t.originalLine,
          side: t.side,
          outdated: t.outdated,
          url: `${ref.url}#discussion_r${t.id}`,
          diffHunk: t.diffHunk,
          comments: t.comments
            .filter((c) => !signed(c.body))
            .map((c) => ({
              url: `${ref.url}#discussion_r${c.id}`,
              author: c.author,
              body: c.body,
            })),
        }))
        .filter((t) => t.comments.length > 0);
      const conversation = conversationOf(issueComments, reviews)
        .filter((c) => !signed(c.body))
        .map((c) => ({
          url: `${ref.url}#${c.kind === "review" ? "pullrequestreview-" : "issuecomment-"}${c.id}`,
          author: c.author,
          body: c.body,
          ...(c.reviewState ? { reviewState: c.reviewState } : {}),
        }));
      return { threads, conversation };
    },

    /**
     * CI checks on a pushed commit, for the CI watcher. A missing token is
     * reported as `missingToken` (a background job never opens the token
     * modal), and a rate limit as {@link CiRateLimitedError}.
     */
    async ciChecks(target: CiTarget, signal: AbortSignal): Promise<CiReadResult> {
      let client: GitHubClient;
      try {
        client = await ciClient(target);
      } catch (error) {
        if (error instanceof MissingCredentialError) {
          return { checks: [], unreadable: [], missingToken: true };
        }
        throw error;
      }
      try {
        return await readCommitChecks(client, target, signal);
      } catch (error) {
        if (error instanceof GitHubError && error.cause === "rate-limited") {
          throw new CiRateLimitedError(error.message);
        }
        throw error;
      }
    },

    /** The end of a failing check's log or output, for a Fix CI round. */
    async ciLogTail(
      target: CiTarget,
      check: CiCheck,
      signal: AbortSignal,
    ): Promise<string | undefined> {
      return readCheckLog(await ciClient(target), target, check, signal);
    },

    /** Opens a pull request on the host of the repo's remote. */
    async openPullRequest(action: OpenPullRequestAction): Promise<{ url: string }> {
      const { connection, token } = await connections.requireCredential({
        kind: "github",
        remote: `https://${action.host}/${action.owner}/${action.repo}.git`,
      });
      const client = createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
      const { url } = await client.createPullRequest({
        owner: action.owner,
        repo: action.repo,
        head: action.head,
        base: action.base,
        title: action.title,
        body: action.body,
      });
      return { url };
    },

    /** Posts a conversation comment on the task's pull request, signed as blackwall's. */
    async commentOnPullRequest(task: Task, body: string): Promise<{ url: string }> {
      const origin = requirePr(task);
      const { url } = await (await prClient(origin)).addComment(origin, signComment(body));
      return { url };
    },

    /**
     * Posts a comment on a GitHub issue task's issue (given the task, or the
     * origin of one not created yet), signed as blackwall's.
     */
    async commentOnIssue(target: Task | IssueOrigin, body: string): Promise<{ url: string }> {
      const origin = "kind" in target ? target : issueOrigin(target);
      if (!origin) throw new Error("The task has no GitHub issue");
      const { url } = await (await prClient(origin)).addComment(origin, signComment(body));
      return { url };
    },

    /** Resolves when the follow-up target's connection has a token; throws `MissingCredentialError` when not. */
    async requireIssueCredential({ connectionId }: FollowUpIssueTarget): Promise<void> {
      await connections.credentialById(connectionId);
    },

    /** Opens a follow-up as an issue in the target repo, its body signed as blackwall's. */
    async createIssue(
      { owner, repo, connectionId }: FollowUpIssueTarget,
      { title, body }: { title: string; body: string },
    ): Promise<{ number: number; url: string }> {
      const { connection, token } = await connections.credentialById(connectionId);
      const client = createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
      return client.createIssue({ owner, repo, title, body: signComment(body) });
    },

    /** Assigns a GitHub issue to the token's user; already assigned is fine. */
    async assignIssue(origin: IssueOrigin): Promise<{ login: string }> {
      return (await prClient(origin)).assignToViewer(origin);
    },

    /**
     * Submits a `COMMENT` review, or `APPROVE` when the user ticked Approve,
     * on the task's pull request: findings on a line of the PR's diff become
     * inline comments, the rest go in the body, which is signed as blackwall's.
     * The user's own inline comments are signed as written by a human.
     */
    async reviewPullRequest(
      task: Task,
      findings: readonly Finding[],
      { approve }: { approve: boolean },
    ): Promise<{ url: string }> {
      const origin = requirePr(task);
      const client = await prClient(origin);
      const [pr, diff] = await Promise.all([
        client.getPullRequest(origin),
        client.getPullRequestDiff(origin),
      ]);
      const payload = buildReviewPayload(findings, {
        diff,
        commitId: pr.head.sha,
        event: approve ? "APPROVE" : "COMMENT",
        signUserComment: signHumanComment,
      });
      const { url } = await client.createReview(origin, {
        ...payload,
        body: signComment(payload.body),
      });
      return { url };
    },

    /**
     * Whether the PR task's branch holds only the token user's own commits and
     * the PR is their own from the base repository (see `pullRequestOwnedBy`).
     * Throws for other tasks, without a token, and on GitHub failures; callers
     * treat a throw as unchecked.
     */
    async prBranchOwned(task: Task, signal?: AbortSignal): Promise<boolean> {
      const origin = requirePr(task);
      const client = await prClient(origin);
      signal?.throwIfAborted();
      const [viewer, pr, commits] = await Promise.all([
        client.getViewer(signal),
        client.getPullRequest(origin, signal),
        client.listPullRequestCommits(origin, signal),
      ]);
      signal?.throwIfAborted();
      return pullRequestOwnedBy(
        {
          authorLogin: pr.user?.login ?? null,
          headRepo: pr.head.repo?.full_name ?? null,
          baseRepo: pr.base.repo?.full_name ?? `${origin.owner}/${origin.repo}`,
        },
        commits,
        viewer.login,
      );
    },

    /**
     * Whether the PR task's pull request is open or closed, and if merged,
     * into which branch; the memory releaser asks this. Throws for other
     * tasks, without a token and on GitHub failures.
     */
    async pullRequestMergeState(task: Task, signal?: AbortSignal): Promise<PullRequestMergeState> {
      const origin = requirePr(task);
      const client = await prClient(origin);
      signal?.throwIfAborted();
      const pr = await client.getPullRequest(origin, signal);
      return {
        state: pr.state === "closed" ? "closed" : "open",
        merged: pr.merged ?? false,
        baseRef: pr.base.ref,
      };
    },
  };
}

type BranchFor = (task: Task) => Promise<string | undefined>;

/** Asks each origin's hook in turn; the first that knows the task answers. */
export function firstBranchFor(...hooks: BranchFor[]): BranchFor {
  return async (task) => {
    for (const hook of hooks) {
      const branch = await hook(task);
      if (branch !== undefined) return branch;
    }
    return undefined;
  };
}

/** Asks each origin's context provider in turn; the first that knows the task answers. */
export function firstOriginContext(...providers: OriginContextProvider[]): OriginContextProvider {
  return async (task, signal) => {
    for (const provider of providers) {
      const context = await provider(task, signal);
      if (context !== undefined) return context;
    }
    return undefined;
  };
}

/**
 * Runs `search` on every GitHub/GHE connection with a token in parallel and
 * merges the rows, newest first. A host that fails is listed in `errors`; the
 * other hosts' rows still come back.
 */
async function searchEveryGitHubHost<T extends { updatedAt: string }>(
  connections: Pick<ConnectionService, "list" | "credentialById">,
  fetchImpl: Fetch | undefined,
  search: (client: GitHubClient) => Promise<T[]>,
): Promise<{
  rows: (Omit<T, "updatedAt"> & { updatedAt: Date })[];
  errors: { host: string; message: string }[];
}> {
  const github = connections.list().filter((conn) => conn.kind === "github" && conn.hasToken);
  const results = await Promise.allSettled(
    github.map(async (conn) => {
      const { connection, token } = await connections.credentialById(conn.id);
      return search(createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl));
    }),
  );
  const rows: (Omit<T, "updatedAt"> & { updatedAt: Date })[] = [];
  const errors: { host: string; message: string }[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      rows.push(...result.value.map((row) => ({ ...row, updatedAt: new Date(row.updatedAt) })));
    } else {
      const message =
        result.reason instanceof Error ? result.reason.message : String(result.reason);
      errors.push({ host: connectionHost(github[i]!), message });
    }
  });
  rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  return { rows, errors };
}

export interface PullRequestRoutesOptions {
  connections: Pick<ConnectionService, "resolve" | "list" | "credentialById" | "requireCredential">;
  repos: Pick<RepoService, "list">;
  /** Finishes the blackwall tasks behind a pull request merged through `/merge`. */
  tasks?: Pick<TaskPipeline, "finishMergedPullRequest">;
  fetch?: Fetch;
  log?: (message: string) => void;
}

/**
 * The merge methods to offer, in GitHub's order: each one the repo does not
 * explicitly turn off. GitHub leaves the settings out for a token that can't
 * push to the repo (a fork PR into upstream), and `repo` is null when it
 * could not be read; then, like when all are off, all three are offered and
 * GitHub refuses the ones it doesn't allow.
 */
export function mergeMethodsOf(
  repo: {
    allowMergeCommit?: boolean | undefined;
    allowSquashMerge?: boolean | undefined;
    allowRebaseMerge?: boolean | undefined;
  } | null,
): MergeMethod[] {
  if (!repo) return [...MERGE_METHODS];
  const allowed: Record<MergeMethod, boolean | undefined> = {
    merge: repo.allowMergeCommit,
    squash: repo.allowSquashMerge,
    rebase: repo.allowRebaseMerge,
  };
  const methods = MERGE_METHODS.filter((method) => allowed[method] !== false);
  return methods.length > 0 ? methods : [...MERGE_METHODS];
}

/**
 * `POST /lookup`: resolves a pasted PR link to a task origin (with the
 * host's connection) and the registered repo. A null `repoId` tells the new
 * task form to offer registering the repo first.
 *
 * `GET /review-requests`: the open PRs waiting on the user's review on every
 * GitHub/GHE connection with a token, newest first. A host that fails is
 * listed in `errors`; the other hosts' PRs still come back. Each PR carries its
 * registered repo (`repoId`, null when no repo's `origin` is the PR's
 * repository) and its host's connection (`connectionId`), resolved as `/lookup` does.
 *
 * `GET /mine`: the open PRs the user wrote on every GitHub/GHE connection with
 * a token, drafts and approved ones included, with their checks and latest
 * outside activity; rows and `errors` as for `/review-requests`.
 *
 * `GET /detail?url=`: one PR for the My pull requests view: its branches,
 * review decision, mergeability, checks, conversation and review threads, and
 * the merge methods to offer (see {@link mergeMethodsOf}).
 *
 * `POST /merge`: merges the PR with the user's method, only if its head is
 * still the `sha` they saw, then finishes the blackwall tasks behind it.
 * GitHub's refusal comes back as a 409 with its message.
 *
 * `POST /stack`: the open PRs of a PR's stack, bottom first, so the new task
 * form can ask whether to review the whole stack. Empty when the PR is not
 * stacked or GitHub fails, so a failed lookup never blocks adding the item.
 *
 * `/detail`, `/merge` and `/stack` answer a missing token with the token
 * modal's error.
 */
export function pullRequestRoutes({
  connections,
  repos,
  tasks,
  fetch: fetchImpl,
  log = console.error,
}: PullRequestRoutesOptions): Hono {
  const routes = new Hono();

  /** The PR at `url` and a client for its host; null for a link that is not a PR. */
  async function pullRequestClient(url: string) {
    const ref = parsePullRequestUrl(url);
    if (!ref) return null;
    const { connection, token } = await connections.requireCredential({
      kind: "github",
      remote: ref.url,
    });
    return { ref, client: createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl) };
  }

  const notPullRequest = "Expected a pull request link like https://github.com/owner/repo/pull/1";

  routes.get("/mine", async (c) => {
    const { rows, errors } = await searchEveryGitHubHost(connections, fetchImpl, (client) =>
      client.searchAuthoredPullRequests(),
    );
    const registered = repos.list();
    const pullRequests = rows.map((pr) => {
      const ref = parsePullRequestUrl(pr.url);
      const repo = ref && findRepoForPullRequest(registered, ref);
      const connection = connections.resolve({ kind: "github", remote: pr.url });
      return { ...pr, repoId: repo?.id ?? null, connectionId: connection?.id ?? null };
    });
    return c.json<MyPullRequests>({ pullRequests, errors });
  });

  routes.get("/detail", async (c) => {
    const target = await pullRequestClient(c.req.query("url") ?? "");
    if (!target) return c.json({ error: notPullRequest }, 400);
    try {
      return c.json<MyPullRequestDetail>(await readDetail(target.ref, target.client));
    } catch (error) {
      if (error instanceof GitHubError) return c.json({ error: error.message }, 502);
      throw error;
    }
  });

  routes.post("/stack", async (c) => {
    const input = pullRequestStackLookupInputSchema.safeParse(await readJson(c));
    if (!input.success) {
      return badRequest(c, input.error.issues);
    }
    const target = await pullRequestClient(input.data.url);
    if (!target) return c.json({ error: notPullRequest }, 400);
    try {
      const members = await findPullRequestStack(target.client, target.ref);
      const prs =
        members.length >= 2
          ? members.map(({ number, title, url }) => ({ number, title, url }))
          : [];
      return c.json<PullRequestStackLookup>({ prs });
    } catch (error) {
      if (error instanceof GitHubError) return c.json<PullRequestStackLookup>({ prs: [] });
      throw error;
    }
  });

  async function readDetail(ref: PullRequestRef, client: GitHubClient) {
    const [pr, status, reviewComments, issueComments, reviews, repo] = await Promise.all([
      client.getPullRequest(ref),
      client.getPullRequestStatus(ref),
      client.listReviewComments(ref),
      client.listIssueComments(ref),
      client.listReviews(ref),
      client.getRepo(ref).catch((error: unknown) => {
        if (error instanceof GitHubError) return null;
        throw error;
      }),
    ]);
    const { checks, unreadable } = await readCommitChecks(client, {
      owner: ref.owner,
      repo: ref.repo,
      sha: pr.head.sha,
    });
    const checksHint =
      unreadable.length === 0
        ? null
        : unreadable.some((u) => u.reason === "sso")
          ? ciSsoHint(ref.host)
          : ciScopeHint(ref.host);
    return {
      url: ref.url,
      title: pr.title,
      base: pr.base.ref,
      head: pr.head.ref,
      headSha: pr.head.sha,
      draft: pr.draft ?? false,
      reviewDecision: status.reviewDecision,
      mergeable: status.mergeable,
      mergeMethods: mergeMethodsOf(repo),
      reviewers: status.reviewers,
      checks,
      checksHint,
      conversation: conversationOf(issueComments, reviews).map((item) => ({
        id: item.id,
        kind: item.kind,
        author: item.author,
        body: item.body,
        createdAt: item.created ? new Date(item.created) : null,
        reviewState: item.reviewState ?? null,
        url: `${ref.url}#${item.kind === "review" ? "pullrequestreview-" : "issuecomment-"}${item.id}`,
      })),
      threads: groupReviewThreads(reviewComments).map((t) => ({
        id: t.id,
        path: t.path,
        line: t.line,
        startLine: t.startLine,
        side: t.side,
        outdated: t.outdated,
        url: t.url,
        diffHunk: t.diffHunk,
        comments: t.comments.map((comment) => ({
          id: comment.id,
          author: comment.author,
          body: comment.body,
          createdAt: comment.created ? new Date(comment.created) : null,
        })),
      })),
    } satisfies MyPullRequestDetail;
  }

  routes.post("/merge", async (c) => {
    const input = mergePullRequestInputSchema.safeParse(await readJson(c));
    if (!input.success) {
      return badRequest(c, input.error.issues);
    }
    const target = await pullRequestClient(input.data.url);
    if (!target) return c.json({ error: notPullRequest }, 400);
    const { ref, client } = target;
    let merged: { sha: string; merged: boolean };
    try {
      merged = await client.mergePullRequest(ref, {
        method: input.data.method,
        sha: input.data.sha,
      });
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      // 405: not mergeable or the method is not allowed; 409: the head moved.
      const refused = error.status === 405 || error.status === 409;
      return c.json({ error: error.message }, refused ? 409 : 502);
    }
    let finishedTaskIds: string[] = [];
    if (tasks) {
      try {
        finishedTaskIds = await tasks.finishMergedPullRequest(ref.url);
      } catch (error) {
        log(
          `Merged ${ref.url}, but finishing its tasks failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return c.json<MergePullRequestResult>({ ...merged, finishedTaskIds });
  });

  routes.get("/review-requests", async (c) => {
    const { rows, errors } = await searchEveryGitHubHost(connections, fetchImpl, (client) =>
      client.searchReviewRequests(),
    );
    const registered = repos.list();
    const pullRequests = rows.map((pr) => {
      const ref = parsePullRequestUrl(pr.url);
      const repo = ref && findRepoForPullRequest(registered, ref);
      const connection = connections.resolve({ kind: "github", remote: pr.url });
      return { ...pr, repoId: repo?.id ?? null, connectionId: connection?.id ?? null };
    });
    return c.json<ReviewRequests>({ pullRequests, errors });
  });

  routes.post("/lookup", async (c) => {
    const input = pullRequestLookupInputSchema.safeParse(await readJson(c));
    if (!input.success) {
      return badRequest(c, input.error.issues);
    }
    const ref = parsePullRequestUrl(input.data.url);
    if (!ref)
      return c.json(
        { error: "Expected a pull request link like https://github.com/owner/repo/pull/1" },
        400,
      );
    const connection = connections.resolve({ kind: "github", remote: ref.url });
    const repo = findRepoForPullRequest(repos.list(), ref);
    return c.json<PullRequestLookup>({
      origin: {
        kind: "github-pr",
        url: ref.url,
        owner: ref.owner,
        repo: ref.repo,
        number: ref.number,
        connectionId: connection?.id ?? null,
      },
      repoId: repo?.id ?? null,
    });
  });

  return routes;
}

export interface RepoIssueSourceOptions {
  connections: Pick<ConnectionService, "resolve" | "list" | "credentialById">;
  fetch?: Fetch;
}

export type RepoIssueSource = ReturnType<typeof createRepoIssueSource>;

/**
 * Reads a repo's open GitHub issues for the Backlog and the backlog runner,
 * never asking for a token.
 */
export function createRepoIssueSource({ connections, fetch: fetchImpl }: RepoIssueSourceOptions) {
  const viewers = new Map<string, string>();

  return {
    /**
     * The open issues of the repo's `origin` repository, whoever they are
     * assigned to, at most the 100 most recently updated, newest first. Empty
     * when the repo has no GitHub remote or its connection has no token; a
     * host failure is listed in `errors`, never thrown.
     */
    async listRepoIssues(repo: Repo, signal?: AbortSignal): Promise<RepoIssues> {
      const none: RepoIssues = { issues: [], errors: [] };
      const slug = repo.remoteUrl ? parseRemoteSlug(repo.remoteUrl) : undefined;
      if (!repo.remoteUrl || !slug) return none;
      const connection = connections.resolve({ kind: "github", remote: repo.remoteUrl });
      const view = connection && connections.list().find((conn) => conn.id === connection.id);
      if (!connection || !view?.hasToken) return none;
      try {
        const { token } = await connections.credentialById(connection.id);
        const client = createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
        const rows = await client.searchRepoIssues({ owner: slug.owner, repo: slug.repo }, signal);
        const issues = rows
          .map((issue) => ({
            ...issue,
            updatedAt: new Date(issue.updatedAt),
            repoId: repo.id,
            connectionId: connection.id,
          }))
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
        return { issues, errors: [] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { issues: [], errors: [{ host: connectionHost(connection), message }] };
      }
    },

    /** The login of a connection's token user, cached per connection; throws on failure. */
    async viewerLogin(connectionId: string): Promise<string> {
      const cached = viewers.get(connectionId);
      if (cached !== undefined) return cached;
      const { connection, token } = await connections.credentialById(connectionId);
      const client = createGitHubClient({ baseUrl: connection.baseUrl, token }, fetchImpl);
      const { login } = await client.getViewer();
      viewers.set(connectionId, login);
      return login;
    },
  };
}

export interface IssueRoutesOptions {
  connections: Pick<ConnectionService, "resolve" | "list" | "credentialById">;
  repos: Pick<RepoService, "list">;
  fetch?: Fetch;
  /** Shared with the backlog runner; built from `connections` and `fetch` when omitted. */
  source?: Pick<RepoIssueSource, "listRepoIssues">;
}

/**
 * `POST /lookup`: resolves a pasted GitHub issue link to a task origin (with
 * the host's connection) and the registered repo of the issue's repository.
 * A null `repoId` leaves the repo to the user, since an issue can be worked
 * on in another repo.
 *
 * `GET /assigned`: the open issues assigned to the user on every GitHub/GHE
 * connection with a token, newest first. A host that fails is listed in
 * `errors`; the other hosts' issues still come back. Each issue carries its
 * registered repo (`repoId`, null when no repo's `origin` is the issue's
 * repository) and its host's connection (`connectionId`), resolved as `/lookup` does.
 *
 * `GET /repo/:repoId`: the open issues of the repo's `origin` repository,
 * whoever they are assigned to, at most the 100 most recently updated, newest
 * first. Empty when the repo has no GitHub remote or its connection has no
 * token, so polling never asks for one; a host failure is listed in `errors`.
 */
export function issueRoutes({
  connections,
  repos,
  fetch: fetchImpl,
  source = createRepoIssueSource({ connections, ...(fetchImpl ? { fetch: fetchImpl } : {}) }),
}: IssueRoutesOptions): Hono {
  const routes = new Hono();

  routes.get("/assigned", async (c) => {
    const { rows, errors } = await searchEveryGitHubHost(connections, fetchImpl, (client) =>
      client.searchAssignedIssues(),
    );
    const registered = repos.list();
    const issues = rows.map((issue) => {
      const ref = parseIssueUrl(issue.url);
      const repo = ref && findRepoForPullRequest(registered, ref);
      const connection = connections.resolve({ kind: "github", remote: issue.url });
      return { ...issue, repoId: repo?.id ?? null, connectionId: connection?.id ?? null };
    });
    return c.json<AssignedIssues>({ issues, errors });
  });

  routes.get("/repo/:repoId", async (c) => {
    const repoId = c.req.param("repoId");
    const repo = repos.list().find((r) => r.id === repoId);
    if (!repo) return c.json({ error: `Repo ${repoId} not found` }, 404);
    return c.json<RepoIssues>(await source.listRepoIssues(repo));
  });

  routes.post("/lookup", async (c) => {
    const input = issueLookupInputSchema.safeParse(await readJson(c));
    if (!input.success) {
      return badRequest(c, input.error.issues);
    }
    const ref = parseIssueUrl(input.data.url);
    if (!ref)
      return c.json(
        { error: "Expected an issue link like https://github.com/owner/repo/issues/1" },
        400,
      );
    const connection = connections.resolve({ kind: "github", remote: ref.url });
    const repo = findRepoForPullRequest(repos.list(), ref);
    return c.json<IssueLookup>({
      origin: {
        kind: "github-issue",
        url: ref.url,
        owner: ref.owner,
        repo: ref.repo,
        number: ref.number,
        connectionId: connection?.id ?? null,
      },
      repoId: repo?.id ?? null,
    });
  });

  return routes;
}
