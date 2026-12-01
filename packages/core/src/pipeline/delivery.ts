import {
  DELIVERY_TARGETS,
  originRef,
  type DeliveryAction,
  type DeliveryConfirmation,
  type DeliveryPlan,
  type DeliverySquash,
  type DeliveryTarget,
  type Finding,
  type FollowUpDestination,
  type Run,
  type Task,
} from "@blackwall/shared";
import { MissingCredentialError } from "../connections/service.js";
import type { Repositories } from "../db/repositories.js";
import { prBranchName } from "../git/branches.js";
import { errorMessage } from "../git/errors.js";
import type { GitService } from "../git/service.js";
import { defaultBranchOf } from "../repos/service.js";
import {
  createFollowUpTasks,
  followUpIssueBody,
  resolveFollowUps,
  type FollowUpIssueTarget,
  type ResolvedFollowUp,
} from "./follow-ups.js";
import {
  commitKey,
  commitMessage,
  commitWithRewrites,
  conventionalType,
  forkPoint,
  taskHead,
  withoutLeftovers,
} from "./stages.js";
import { InvalidGateResponseError, pipelineKind } from "./transitions.js";

/** A confirmed delivery action failed. The message is safe to show the user. */
export class DeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeliveryError";
  }
}

/** What delivery performs: an action the user confirmed, or the squash before them. */
export type DeliveryStep = DeliveryTarget | "squash";

/** Step event logged for each delivery action performed. */
export const DELIVERY_DONE_EVENT = "delivery.done";

/** Step event logged when a delivery action fails. */
export const DELIVERY_FAILED_EVENT = "delivery.failed";

/** Step event logged when the rebase onto main stops on conflicts the implementer resolves. */
export const DELIVERY_CONFLICT_EVENT = "delivery.conflict";

/** Step event logged for each follow-up `create-tasks` created, as soon as it exists. */
export const DELIVERY_FOLLOW_UP_EVENT = "delivery.follow-up";

/** Every step event type delivery logs. */
export const DELIVERY_EVENT_TYPES = [
  DELIVERY_DONE_EVENT,
  DELIVERY_FAILED_EVENT,
  DELIVERY_CONFLICT_EVENT,
  DELIVERY_FOLLOW_UP_EVENT,
] as const;

/**
 * Payload of a {@link DELIVERY_FOLLOW_UP_EVENT}: which follow-up (its index in
 * the task's follow-ups) was created where, with the issue's link.
 */
export interface FollowUpOutcome {
  index: number;
  title: string;
  destination: FollowUpDestination;
  url: string | null;
}

/** Payload of a {@link DELIVERY_CONFLICT_EVENT}: the rebase that stopped and its conflicted files. */
export interface MergeConflict {
  branch: string;
  into: string;
  files: string[];
}

/** Payload of a {@link DELIVERY_DONE_EVENT}: the action, and where it went (a link, a sha, a branch). */
export interface DeliveryOutcome {
  action: DeliveryStep;
  detail: string;
}

/**
 * Step event logged when a GitHub issue task comments on its issue during the
 * run (at plan approval), on the step the task waited on.
 */
export const ISSUE_COMMENT_EVENT = "issue.commented";

/** Payload of an {@link ISSUE_COMMENT_EVENT}: the comment's link and when it was posted. */
export interface IssueCommentOutcome {
  url: string;
  at: "plan-approval";
}

/** Host and `owner/repo` of a GitHub/GHE remote. */
export interface RemoteSlug {
  host: string;
  owner: string;
  repo: string;
}

export type OpenPullRequestAction = Extract<DeliveryAction, { kind: "open-pr" }>;

/**
 * The outward calls delivery makes, implemented by the server with the
 * GitHub/GHE and Jira clients and the task's connections.
 */
export interface DeliveryPorts {
  /** Host and `owner/repo` of a git remote URL; undefined when it is not one. */
  parseRemote(remoteUrl: string): RemoteSlug | undefined;
  /** Web link of a Jira issue, when the task's Jira site is known. */
  jiraIssueUrl?(task: Task): string | undefined;
  openPullRequest(task: Task, action: OpenPullRequestAction): Promise<{ url: string }>;
  /** Posts `body` as a conversation comment on the task's pull request. */
  commentOnPullRequest(task: Task, body: string): Promise<{ url: string }>;
  /** Posts `body` as a comment on the task's Jira issue. Never transitions it. */
  commentOnJiraIssue(task: Task, body: string): Promise<{ url: string | null }>;
  /** Posts `body` as a comment on the task's GitHub issue. */
  commentOnGitHubIssue(task: Task, body: string): Promise<{ url: string }>;
  /**
   * Submits a review on the task's pull request with `findings` as inline
   * comments, as a `COMMENT` review, or `APPROVE` when `options.approve`.
   */
  reviewPullRequest(
    task: Task,
    findings: readonly Finding[],
    options: { approve: boolean },
  ): Promise<{ url: string }>;
  /** The GitHub/GHE connection for a git remote URL; null when none matches. */
  githubConnectionId(remoteUrl: string): string | null;
  /** Resolves when the target's connection has a token; throws `MissingCredentialError` when not. */
  requireIssueCredential(target: FollowUpIssueTarget): Promise<void>;
  /** Opens an issue in the target repo; the body is signed as blackwall's. */
  createIssue(
    target: FollowUpIssueTarget,
    issue: { title: string; body: string },
  ): Promise<{ number: number; url: string }>;
}

/**
 * Throws a {@link DeliveryError} when an in-repo task's folder is not on the
 * task's branch, so delivery never squashes or rebases another branch.
 */
export async function assertOnTaskBranch(
  git: Pick<GitService, "currentBranch">,
  task: Pick<Task, "inRepo" | "branch" | "worktreePath">,
): Promise<void> {
  if (!task.inRepo || !task.worktreePath || !task.branch) return;
  const current = await git.currentBranch(task.worktreePath);
  if (current !== task.branch) {
    throw new DeliveryError(
      `The repo folder is on ${current ?? "a detached HEAD"}, not the task's branch ${task.branch}; check ${task.branch} out there, then finish again`,
    );
  }
}

/** Delivery targets that rewrite, push or merge the task's branch. */
const GIT_TARGETS: readonly DeliveryTarget[] = ["push-branch", "merge-main"];

export type DeliveryGit = Pick<
  GitService,
  | "isProtected"
  | "mergeBase"
  | "commitsSince"
  | "squash"
  | "push"
  | "remoteUrl"
  | "finishIntoMain"
  | "branchExists"
  | "renameBranch"
  | "currentBranch"
>;

/** What the engine hands delivery when the user confirms. */
export interface DeliveryContext {
  task: Task;
  run: Run;
  confirmation: DeliveryConfirmation;
  /** Actions already performed for this run; a retry after a failure skips them. */
  completed: readonly DeliveryStep[];
  /** Logs one performed action, as soon as it is done. */
  record(outcome: DeliveryOutcome): void;
  /** Follow-ups an earlier attempt of this delivery already created; they are not created again. */
  createdFollowUps: readonly FollowUpOutcome[];
  /** Logs one created follow-up, as soon as it exists. */
  recordFollowUp(outcome: FollowUpOutcome): void;
  /**
   * Has the task's implementer resolve one stop of the rebase onto main in
   * the worktree. Rejects when it could not.
   */
  resolveConflicts(conflict: MergeConflict): Promise<void>;
  /**
   * Has the summarizer rewrite a squash message the repo's commit-msg hook
   * rejected, from the rejected message and the hook's output. Without it, a
   * rejected squash fails at once.
   */
  rewriteCommitMessage?(rejected: string, output: string): Promise<string>;
  /** Saves the squash message that landed, when it differs from the planned one. */
  saveSquashMessage?(message: string): void;
  /** Saves the task's new branch name, right after a free-text task's branch is renamed for its PR. */
  renameBranch?(branch: string): void;
}

/** Plans and performs the finish actions; the engine calls it at the delivery gate. */
export interface Deliverer {
  /** `created`: follow-ups already created in this delivery, marked on the `create-tasks` items. */
  plan(
    task: Task,
    completed: readonly DeliveryStep[],
    created?: readonly FollowUpOutcome[],
  ): Promise<DeliveryPlan>;
  deliver(ctx: DeliveryContext): Promise<void>;
  /**
   * Posts a comment the user confirmed on a GitHub issue task's issue during
   * the run. Refuses any other task.
   */
  commentOnIssue(task: Task, body: string): Promise<{ url: string }>;
}

export interface DelivererOptions {
  git: DeliveryGit;
  repositories: Pick<Repositories, "repos" | "findings" | "backlogItems" | "runs">;
  ports: DeliveryPorts;
  /** Called once per repo that `create-tasks` added backlog items to. */
  onBacklogChanged?(repoId: string): void;
}

/** Actions that send or merge the branch's code; dropped when the branch has no commits. */
const CODE_ACTIONS: readonly DeliveryTarget[] = ["push-branch", "open-pr", "merge-main"];

/** Prefix of a free-text task's branch until it is renamed for a pull request. */
const TEMP_BRANCH_PREFIX = "agent/";

/** Findings a Review PR task offers for posting: everything still active, ignored ones excepted. */
export function postableFindings(findings: readonly Finding[]): Finding[] {
  return findings.filter((f) => f.status === "open" || f.status === "force-fix");
}

function prTitle(task: Task): string {
  const key = commitKey(task);
  return key && !task.title.toUpperCase().startsWith(key) ? `${key} ${task.title}` : task.title;
}

/**
 * The `create-tasks` detail: the backlog items by repo, then the issues'
 * links, e.g. `2 tasks: app: A; app: B; 1 issue: https://…`.
 */
function followUpsDetail(
  outcomes: readonly FollowUpOutcome[],
  items: readonly ResolvedFollowUp[],
): string {
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  const backlog = outcomes.filter((o) => o.destination === "backlog");
  const issues = outcomes.filter((o) => o.destination === "github-issue");
  const parts: string[] = [];
  if (backlog.length > 0 || issues.length === 0) {
    const list = backlog.map((o) => `${items[o.index]?.repoName ?? "?"}: ${o.title}`).join("; ");
    parts.push(`${count(backlog.length, "task")}: ${list}`);
  }
  if (issues.length > 0) {
    parts.push(
      `${count(issues.length, "issue")}: ${issues.map((o) => o.url ?? o.title).join(", ")}`,
    );
  }
  return parts.join("; ");
}

/** Prompt for the implementer resolving a stop of the rebase onto main. */
export function conflictResolutionPrompt(
  task: Task,
  { branch, into, files }: MergeConflict,
): string {
  const summary = task.summary?.trim();
  return [
    `Blackwall is rebasing this task's branch \`${branch}\` onto \`${into}\` to merge it, and the rebase stopped on conflicts in:`,
    ...files.map((f) => `- ${f}`),
    "",
    `The task: ${task.title}`,
    ...(summary ? ["", summary] : []),
    "",
    `Resolve the conflicts in the worktree. Keep the changes from \`${into}\` and reapply this task's intent on top of them. Remove every conflict marker (<<<<<<<, |||||||, =======, >>>>>>>).`,
    "If a file was deleted on one side and changed on the other, either keep the file with the right content or delete it.",
    "Only edit or delete the conflicted files as needed. Do not run `git add`, `git commit`, `git rebase` or any other git command that changes the index or history, and make no unrelated changes: blackwall stages your resolution and continues the rebase.",
  ].join("\n");
}

/**
 * Delivery at finish (AGENTS.md, Design rules). The plan lists each action with
 * its exact target: a PR task pushes its branch and comments on the PR, a
 * Jira task pushes its branch, opens a PR and comments on the issue (no
 * transitions), a GitHub issue task does the same with a PR body that ends
 * `Closes owner/repo#n`. PR bodies and comments carry the short summary,
 * falling back to the full one without the findings left open for tasks
 * summarized without it. A free-text task either rebases onto the repo's local
 * default branch, resolving conflicts with the implementer, and fast-forwards it,
 * or, with a GitHub/GHE remote, renames its `agent/` branch to `feat/<slug>` (or
 * `fix/…`), pushes it and opens a PR; never both, and once pushed it is never
 * merged locally. PRs target the default branch too. A
 * Review PR task posts the selected findings
 * as a review, approving the PR only when the user opts in. Any task with follow-ups the summarizer proposed also offers
 * `create-tasks`, last, which adds the picked ones to their repos' backlogs
 * as waiting items or, for an item whose repo's origin is a GitHub/GHE repo
 * with a connection, opens them as issues there; it needs no worktree. Every
 * token it needs is checked before anything is created, each created item is
 * logged at once, and a retry skips the logged ones. A branch with no commits of its own
 * (an analysis-only task) offers no push, PR or merge, and a protected head
 * branch (main, master or the repo's default branch) offers no push or PR. Only the
 * actions the user confirmed are performed, in that order, after an optional
 * squash, whose message the summarizer rewrites (and the task saves) when the
 * repo's commit-msg hook rejects it. A task delivered before (a Fix CI round) is not offered `open-pr`
 * again, and squashes only the commits after the pushed `origin/<branch>`.
 * A task split into subtasks has no code of its own: it offers only its
 * issue or Jira comment (the subtasks' pull requests), no squash and no
 * follow-ups, which belong to the subtasks.
 */
export function createDeliverer({
  git,
  repositories: r,
  ports,
  onBacklogChanged,
}: DelivererOptions): Deliverer {
  /**
   * Where the task's own commits start: the PR head on the remote, or the fork
   * point from the repo's default branch.
   */
  async function squashBase(task: Task, worktree: string): Promise<string | undefined> {
    const main = defaultBranchOf(r.repos, task.repoId);
    if (task.origin.kind !== "github-pr") {
      return forkPoint(task, git, worktree, main, taskHead(task));
    }
    try {
      return await git.mergeBase(worktree, `origin/${task.branch}`);
    } catch {
      return undefined;
    }
  }

  /**
   * Where the commits not yet pushed start: `origin/<branch>` once an earlier
   * delivery pushed the branch, else {@link squashBase}. Squashing from here
   * never rewrites what was already sent, as the push does not force.
   */
  async function pushedBase(task: Task, worktree: string): Promise<string | undefined> {
    if (task.branch && task.deliveryTargets.includes("push-branch")) {
      try {
        return await git.mergeBase(worktree, `origin/${task.branch}`, taskHead(task));
      } catch {
        // The remote branch is gone or was never fetched: fall back to the fork point.
      }
    }
    return squashBase(task, worktree);
  }

  async function squashPlan(
    task: Task,
    completed: readonly DeliveryStep[],
  ): Promise<DeliverySquash | null> {
    const worktree = task.worktreePath;
    // Squashing after the push would rewrite what was already sent.
    if (!worktree || completed.includes("push-branch")) return null;
    const base = await pushedBase(task, worktree);
    if (!base) return null;
    const commits = await git.commitsSince(worktree, base, taskHead(task));
    if (commits < 2) return null;
    return {
      commits,
      base,
      message: commitMessage(task.squashMessage ?? task.title, commitKey(task)),
    };
  }

  /** The origin git reports now, so a remote added or changed after registration counts. */
  async function liveRemote(task: Task): Promise<string | null> {
    const cwd = task.worktreePath ?? r.repos.get(task.repoId)?.path;
    return cwd ? git.remoteUrl(cwd) : null;
  }

  /**
   * The branch a free-text task opens its pull request from: its own once
   * renamed, else {@link prBranchName}, suffixed `-2`, `-3`, … past a branch
   * that exists locally or as a remote-tracking branch.
   */
  async function freeTextPrBranch(task: Task, cwd: string): Promise<string> {
    const branch = task.branch!;
    if (!branch.startsWith(TEMP_BRANCH_PREFIX)) return branch;
    const bug =
      conventionalType(commitMessage(task.squashMessage ?? task.title, undefined)) === "fix";
    const name = prBranchName({ title: task.title, bug, taskId: task.id });
    let candidate = name;
    for (let n = 2; await git.branchExists(cwd, candidate); n += 1) candidate = `${name}-${n}`;
    return candidate;
  }

  /**
   * A free-text task's actions: the local merge or, with a GitHub/GHE remote,
   * a push and PR against the default branch. Once the branch was pushed (in
   * this run or by an earlier delivery), only the push and PR.
   */
  async function freeTextActions(
    task: Task,
    completed: readonly DeliveryStep[],
    main: string,
    body: string,
  ): Promise<DeliveryAction[]> {
    const branch = task.branch!;
    const pushed =
      completed.includes("push-branch") || task.deliveryTargets.includes("push-branch");
    const remoteUrl = await liveRemote(task);
    const slug = remoteUrl ? ports.parseRemote(remoteUrl) : undefined;
    const merge: DeliveryAction[] = pushed ? [] : [{ kind: "merge-main", branch, into: main }];
    if (!remoteUrl || !slug) return merge;
    const cwd = task.worktreePath ?? r.repos.get(task.repoId)?.path;
    const head = pushed || !cwd ? branch : await freeTextPrBranch(task, cwd);
    if (git.isProtected(head, main)) return merge;
    const from = branch.startsWith(TEMP_BRANCH_PREFIX) && head !== branch ? { from: branch } : {};
    const pr: DeliveryAction[] = task.deliveryTargets.includes("open-pr")
      ? []
      : [{ kind: "open-pr", ...slug, head, base: main, title: prTitle(task), body }];
    return [...merge, { kind: "push-branch", branch: head, remote: remoteUrl, ...from }, ...pr];
  }

  /**
   * The task's delivery actions. A Review PR task posts its review with the
   * latest run's postable findings, so a re-review offers only its own.
   */
  async function actions(
    task: Task,
    completed: readonly DeliveryStep[],
  ): Promise<DeliveryAction[]> {
    const { origin, branch } = task;
    if (pipelineKind(task.mode) === "review") {
      if (origin.kind !== "github-pr") return [];
      // Only the latest run's review: earlier runs' findings were offered already.
      const runId = r.runs.listByTask(task.id).at(-1)?.id;
      const findingIds = postableFindings(
        r.findings.listByTask(task.id).filter((f) => f.runId === runId),
      ).map((f) => f.id);
      return [{ kind: "pr-review", url: origin.url, findingIds }];
    }
    if (!branch) return [];
    const main = defaultBranchOf(r.repos, task.repoId);
    const body =
      task.shortSummary?.trim() || (task.summary && withoutLeftovers(task.summary)) || task.title;
    if (origin.kind === "free-text") return freeTextActions(task, completed, main, body);
    const remoteUrl = await liveRemote(task);
    // The harness never pushes a protected branch, so it is not offered.
    const push: DeliveryAction[] =
      remoteUrl && !git.isProtected(branch, main)
        ? [{ kind: "push-branch", branch, remote: remoteUrl }]
        : [];
    /**
     * Opening a PR from the pushed branch, when the remote is a GitHub/GHE
     * repo and no earlier delivery opened one.
     */
    const openPr = (prBody: string): DeliveryAction[] => {
      if (push.length === 0 || task.deliveryTargets.includes("open-pr")) return [];
      const slug = remoteUrl ? ports.parseRemote(remoteUrl) : undefined;
      return slug
        ? [
            {
              kind: "open-pr",
              ...slug,
              head: branch,
              base: main,
              title: prTitle(task),
              body: prBody,
            },
          ]
        : [];
    };

    switch (origin.kind) {
      case "github-pr":
        return [...push, { kind: "pr-comment", url: origin.url, body }];
      case "jira-issue":
        return [
          ...push,
          ...openPr(body),
          { kind: "jira-comment", key: origin.key, url: ports.jiraIssueUrl?.(task) ?? null, body },
        ];
      case "github-issue":
        // The full reference links (and on merge closes) the issue even from another repo.
        return [
          ...push,
          ...openPr(`${body}\n\nCloses ${originRef(origin)}`),
          { kind: "issue-comment", url: origin.url, body },
        ];
    }
  }

  /**
   * Whether the branch has commits since its fork point from the default branch. Unknown
   * (no worktree, no merge base) counts as yes, so the code actions stay. Measured from
   * the fork point even after a push, so a Fix CI round without a new commit still
   * offers the push.
   */
  async function hasCommits(task: Task): Promise<boolean> {
    const worktree = task.worktreePath;
    if (!worktree) return true;
    const base = await squashBase(task, worktree);
    if (!base) return true;
    return (await git.commitsSince(worktree, base, taskHead(task))) > 0;
  }

  /** A registered repo's origin as git reports it now; null without one or when the folder is gone. */
  async function repoRemote(task: Task, repoId: string): Promise<string | null> {
    try {
      if (repoId === task.repoId) return await liveRemote(task);
      const path = r.repos.get(repoId)?.path;
      return path ? await git.remoteUrl(path) : null;
    } catch {
      return null;
    }
  }

  /** Where follow-ups in each repo can become issues: a GitHub/GHE origin with a connection. */
  async function issueTargets(
    task: Task,
    repoIds: Iterable<string>,
  ): Promise<Map<string, FollowUpIssueTarget>> {
    const targets = new Map<string, FollowUpIssueTarget>();
    for (const repoId of new Set(repoIds)) {
      const remote = await repoRemote(task, repoId);
      const slug = remote ? ports.parseRemote(remote) : undefined;
      const connectionId = remote && slug ? ports.githubConnectionId(remote) : null;
      if (slug && connectionId) {
        targets.set(repoId, { owner: slug.owner, repo: slug.repo, connectionId });
      }
    }
    return targets;
  }

  /** The `create-tasks` items, each with its issue target and whether it was created already. */
  async function followUpItems(
    task: Task,
    created: readonly FollowUpOutcome[],
  ): Promise<ResolvedFollowUp[]> {
    const repos = r.repos.list();
    const plain = resolveFollowUps(task, task.followUps, repos);
    const targets = await issueTargets(
      task,
      plain.map((item) => item.repoId),
    );
    const byIndex = new Map(created.map((outcome) => [outcome.index, outcome]));
    return resolveFollowUps(task, task.followUps, repos, targets).map((item, index) => {
      const done = byIndex.get(index);
      return done ? { ...item, created: { destination: done.destination, url: done.url } } : item;
    });
  }

  async function plan(
    task: Task,
    completed: readonly DeliveryStep[],
    created: readonly FollowUpOutcome[] = [],
  ): Promise<DeliveryPlan> {
    const review = pipelineKind(task.mode) === "review";
    let offered = await actions(task, completed);
    if (!review && task.subtasks.length > 0) {
      return {
        actions: offered.filter((a) => !CODE_ACTIONS.includes(a.kind)),
        squash: null,
        completed: completed.filter((c): c is DeliveryTarget => c !== "squash"),
      };
    }
    const codeStarted = CODE_ACTIONS.some((a) => completed.includes(a));
    if (!review && task.origin.kind !== "github-pr" && !codeStarted && !(await hasCommits(task))) {
      offered = offered.filter((a) => !CODE_ACTIONS.includes(a.kind));
    }
    if (!review && task.followUps.length > 0) {
      offered = [...offered, { kind: "create-tasks", items: await followUpItems(task, created) }];
    }
    return {
      actions: offered,
      squash: review ? null : await squashPlan(task, completed),
      completed: completed.filter((c): c is DeliveryTarget => c !== "squash"),
    };
  }

  /** Refuses a confirmation that does not fit the plan, before anything is done. */
  function check(
    { actions: offered, squash }: DeliveryPlan,
    confirmation: DeliveryConfirmation,
    completed: readonly DeliveryStep[],
    task: Task,
  ): void {
    const kinds = new Set(offered.map((a) => a.kind));
    for (const action of confirmation.actions) {
      if (!kinds.has(action)) {
        throw new InvalidGateResponseError(`${action} is not a delivery action for this task`);
      }
    }
    const merging = confirmation.actions.includes("merge-main");
    if (
      merging &&
      (completed.includes("push-branch") || task.deliveryTargets.includes("push-branch"))
    ) {
      throw new InvalidGateResponseError(
        "The branch was pushed; finish it through the pull request",
      );
    }
    if (
      task.origin.kind === "free-text" &&
      merging &&
      (confirmation.actions.includes("push-branch") || confirmation.actions.includes("open-pr"))
    ) {
      throw new InvalidGateResponseError("Merge locally or open a pull request, not both");
    }
    if (confirmation.squash && !squash && !completed.includes("squash")) {
      throw new InvalidGateResponseError("There is nothing to squash");
    }
    const pushed =
      confirmation.actions.includes("push-branch") || completed.includes("push-branch");
    if (confirmation.actions.includes("open-pr") && !pushed) {
      throw new InvalidGateResponseError("Opening a pull request needs the branch pushed");
    }
    const review = offered.find((a) => a.kind === "pr-review");
    if (confirmation.findingIds.length > 0 && !confirmation.actions.includes("pr-review")) {
      throw new InvalidGateResponseError("Findings are posted only with the pr-review action");
    }
    if (confirmation.approve && !confirmation.actions.includes("pr-review")) {
      throw new InvalidGateResponseError("Approving is done only with the pr-review action");
    }
    for (const id of confirmation.findingIds) {
      if (!review?.findingIds.includes(id)) {
        throw new InvalidGateResponseError(`Finding ${id} cannot be posted`);
      }
    }
    const createTasks = offered.find((a) => a.kind === "create-tasks");
    const creating = confirmation.actions.includes("create-tasks");
    if (confirmation.followUpIndexes.length > 0 && !creating) {
      throw new InvalidGateResponseError(
        "Follow-ups are created only with the create-tasks action",
      );
    }
    for (const index of confirmation.followUpIndexes) {
      if (!createTasks || index >= createTasks.items.length) {
        throw new InvalidGateResponseError(`Follow-up ${index} is not offered`);
      }
    }
    for (const [key, destination] of Object.entries(confirmation.followUpDestinations)) {
      const index = Number(key);
      if (!confirmation.followUpIndexes.includes(index)) {
        throw new InvalidGateResponseError(`Follow-up ${key} has a destination but is not picked`);
      }
      // An item created already is skipped, wherever this confirmation sends it.
      const item = createTasks?.items[index];
      if (destination === "github-issue" && !item?.created && !item?.issueTarget) {
        throw new InvalidGateResponseError(
          `Follow-up ${key} cannot be created as a GitHub issue: its repo has no GitHub origin with a connection`,
        );
      }
    }
    if (
      creating &&
      !completed.includes("create-tasks") &&
      confirmation.followUpIndexes.length === 0
    ) {
      throw new InvalidGateResponseError("Pick at least one follow-up to create");
    }
  }

  async function deliver(ctx: DeliveryContext) {
    const { task, confirmation, completed, record } = ctx;
    const planned = await plan(task, completed, ctx.createdFollowUps);
    check(planned, confirmation, completed, task);
    const worktree = task.worktreePath;
    const target = <K extends DeliveryAction["kind"]>(kind: K) =>
      planned.actions.find((a): a is Extract<DeliveryAction, { kind: K }> => a.kind === kind)!;

    // An in-repo task's folder may have moved to another branch since; squash,
    // push and merge would then rewrite or discard that branch instead.
    const touchesBranch =
      (confirmation.squash && planned.squash && !completed.includes("squash")) ||
      GIT_TARGETS.some(
        (action) => confirmation.actions.includes(action) && !completed.includes(action),
      );
    if (touchesBranch) await assertOnTaskBranch(git, task);

    if (confirmation.squash && planned.squash && worktree && !completed.includes("squash")) {
      const { base, message: plannedMessage } = planned.squash;
      const { result: sha, message } = await commitWithRewrites(
        (message) => git.squash(worktree, base, message),
        plannedMessage,
        ctx.rewriteCommitMessage,
      );
      if (message !== plannedMessage) ctx.saveSquashMessage?.(message);
      record({ action: "squash", detail: sha ?? base });
    }

    for (const action of DELIVERY_TARGETS) {
      if (!confirmation.actions.includes(action) || completed.includes(action)) continue;
      record({ action, detail: await perform(ctx, action, target) });
    }
  }

  /**
   * Creates the picked follow-ups not created yet: first checks every token
   * the issues need, so a missing one stops it before anything exists, then
   * the backlog items in one transaction, then the issues one by one. Each
   * created item is logged at once; issues that fail are reported together
   * after the rest are done.
   */
  async function createTasks(
    { task, confirmation, createdFollowUps, recordFollowUp }: DeliveryContext,
    items: readonly ResolvedFollowUp[],
  ): Promise<string> {
    const destination = (index: number): FollowUpDestination =>
      confirmation.followUpDestinations[String(index)] ?? "backlog";
    const due = confirmation.followUpIndexes.filter((index) => !items[index]!.created);
    const toBacklog = due.filter((index) => destination(index) === "backlog");
    const toIssues = due.filter((index) => destination(index) === "github-issue");
    const connections = new Map(
      toIssues.map((index) => {
        const issueTarget = items[index]!.issueTarget!;
        return [issueTarget.connectionId, issueTarget];
      }),
    );
    for (const issueTarget of connections.values()) await ports.requireIssueCredential(issueTarget);

    const outcomes: FollowUpOutcome[] = [...createdFollowUps];
    const logged = (outcome: FollowUpOutcome) => {
      recordFollowUp(outcome);
      outcomes.push(outcome);
    };
    if (toBacklog.length > 0) {
      const picked = toBacklog.map((index) => items[index]!);
      const created = createFollowUpTasks({ task, items: picked, backlogItems: r.backlogItems });
      for (const index of toBacklog) {
        logged({ index, title: items[index]!.title, destination: "backlog", url: null });
      }
      for (const repoId of new Set(created.map((item) => item.repoId))) {
        onBacklogChanged?.(repoId);
      }
    }
    const failures: string[] = [];
    for (const index of toIssues) {
      const item = items[index]!;
      const issueTarget = item.issueTarget!;
      try {
        const { url } = await ports.createIssue(issueTarget, {
          title: item.title,
          body: followUpIssueBody(task, item),
        });
        logged({ index, title: item.title, destination: "github-issue", url });
      } catch (error) {
        // A token removed since the check opens the token modal; the retry skips what was logged.
        if (error instanceof MissingCredentialError) throw error;
        failures.push(
          `"${item.title}" (${issueTarget.owner}/${issueTarget.repo}: ${errorMessage(error)})`,
        );
      }
    }
    if (failures.length > 0) {
      const noun = failures.length === 1 ? "issue" : "issues";
      throw new DeliveryError(
        `Could not create ${failures.length} follow-up ${noun}: ${failures.join("; ")}. The other follow-ups were created; finish again to retry.`,
      );
    }
    return followUpsDetail(outcomes, items);
  }

  async function perform(
    ctx: DeliveryContext,
    action: DeliveryTarget,
    target: <K extends DeliveryAction["kind"]>(kind: K) => Extract<DeliveryAction, { kind: K }>,
  ): Promise<string> {
    const { task, confirmation, resolveConflicts, renameBranch } = ctx;
    // Only touches the database and the issue tracker, so it needs no worktree.
    if (action === "create-tasks") return createTasks(ctx, target("create-tasks").items);
    const worktree = task.worktreePath;
    if (!worktree) throw new DeliveryError("The task has no worktree");
    switch (action) {
      case "push-branch": {
        const { branch, remote, from } = target("push-branch");
        const main = defaultBranchOf(r.repos, task.repoId);
        if (from && from !== branch) {
          // A free-text task's temp branch takes its PR name before it leaves the machine.
          await git.renameBranch(worktree, from, branch, main);
          renameBranch?.(branch);
        }
        const into = `origin/${branch}`;
        // Only a branch that is ours on the remote (the PR head, or pushed before) takes in its new commits.
        const integrate =
          task.origin.kind === "github-pr" || task.deliveryTargets.includes("push-branch");
        const result = await git.push(worktree, branch, main, {
          // A PR task's own local branch goes to the PR head.
          ...(task.localBranch ? { localBranch: task.localBranch } : {}),
          ...(integrate
            ? { integrate: { resolve: ({ files }) => resolveConflicts({ branch, into, files }) } }
            : {}),
        });
        if (result.status === "conflict") {
          const why = result.unresolved
            ? ` The implementer could not resolve them: ${result.unresolved}.`
            : "";
          throw new DeliveryError(
            `${into} has commits ${branch} does not, and rebasing onto them hit conflicts in ${result.files.join(", ")}.${why} Nothing was pushed: rebase the branch onto ${into} in the worktree (${worktree}), resolve the conflicts, then finish again.`,
          );
        }
        if (!result.integrated) return `${remote} ${branch}`;
        const resolved =
          result.resolved.length > 0 ? `, resolved conflicts in ${result.resolved.join(", ")}` : "";
        return `${remote} ${branch} (rebased onto ${into}${resolved})`;
      }
      case "open-pr":
        return (await ports.openPullRequest(task, target("open-pr"))).url;
      case "pr-comment":
        return (await ports.commentOnPullRequest(task, target("pr-comment").body)).url;
      case "jira-comment": {
        const { key, body } = target("jira-comment");
        return (await ports.commentOnJiraIssue(task, body)).url ?? key;
      }
      case "issue-comment":
        return (await ports.commentOnGitHubIssue(task, target("issue-comment").body)).url;
      case "merge-main": {
        const { branch, into } = target("merge-main");
        const repo = r.repos.get(task.repoId);
        if (!repo) throw new DeliveryError(`Repo ${task.repoId} not found`);
        const result = await git.finishIntoMain({
          repoPath: repo.path,
          worktreePath: worktree,
          branch,
          into,
          resolve: ({ files }) => resolveConflicts({ branch, into, files }),
        });
        if (result.status === "conflict") {
          const why = result.unresolved
            ? ` The implementer could not resolve them: ${result.unresolved}.`
            : "";
          throw new DeliveryError(
            `Rebasing ${branch} onto ${into} hit conflicts in ${result.files.join(", ")}.${why} Nothing was changed: rebase the branch onto ${into} in the worktree (${worktree}), resolve the conflicts, then finish again.`,
          );
        }
        if (result.status === "not-fast-forward") {
          throw new DeliveryError(
            `${into} moved while ${branch} was rebased onto it; finish again`,
          );
        }
        return result.resolved.length > 0
          ? `${result.sha} (resolved conflicts in ${result.resolved.join(", ")})`
          : result.sha;
      }
      case "pr-review": {
        const findings = confirmation.findingIds.map((id) => {
          const finding = r.findings.get(id);
          if (!finding) throw new DeliveryError(`Finding ${id} not found`);
          return finding;
        });
        return (await ports.reviewPullRequest(task, findings, { approve: confirmation.approve }))
          .url;
      }
    }
  }

  return {
    plan,
    async deliver(ctx) {
      try {
        await deliver(ctx);
      } catch (error) {
        // Validation and missing tokens reach the user as they are (the latter opens the token modal).
        if (
          error instanceof InvalidGateResponseError ||
          error instanceof DeliveryError ||
          error instanceof MissingCredentialError
        ) {
          throw error;
        }
        throw new DeliveryError(errorMessage(error));
      }
    },
    async commentOnIssue(task, body) {
      if (task.origin.kind !== "github-issue") {
        throw new InvalidGateResponseError("Only GitHub issue tasks comment on their issue");
      }
      try {
        return await ports.commentOnGitHubIssue(task, body);
      } catch (error) {
        // A missing token opens the token modal; anything else is the host's own message.
        if (error instanceof MissingCredentialError) throw error;
        throw new DeliveryError(errorMessage(error));
      }
    },
  };
}
