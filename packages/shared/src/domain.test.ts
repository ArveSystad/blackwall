import { describe, expect, it } from "vitest";
import {
  repoBacklogRunnerSchema,
  repoBacklogRunnerUpdateSchema,
  stepSchema,
  chatActionProposalSchema,
  chatActionSchema,
  explorationIssueInRepo,
  chatReplyJsonSchema,
  chatReplySchema,
  chatSendInputSchema,
  chatStateSchema,
  MAX_TITLE_CHARS,
  explorationPatchSchema,
  ISSUE_EXCERPT_CHARS,
  issueExcerpt,
  explorationSchema,
  newExplorationInputSchema,
  taskResumeInputSchema,
  assignedIssuesSchema,
  repoIssuesSchema,
  deliveryConfirmationSchema,
  gateResponseInputSchema,
  githubPrOriginSchema,
  shortSummarySchema,
  summaryCoreSchema,
  summaryOutputJsonSchema,
  summaryOutputSchema,
  MAX_FOLLOW_UPS,
  ROLE_STAGES,
  agentCliFor,
  cliCheckInputSchema,
  cliEnvFor,
  mergeCliEnv,
  repoCliEnvChangeSchema,
  backlogCapFor,
  ciNeedsYou,
  effectiveTrust,
  LOCKED_TRUST,
  agentPermissionOverridesSchema,
  agentInputSchema,
  agentUpdateSchema,
  AGENT_EFFORT_LEVELS,
  effortFlagApplies,
  connectionInputSchema,
  connectionViewSchema,
  deliveryActionSchema,
  diffCommentInputSchema,
  diffCommentsInputSchema,
  findingSchema,
  grillQuestionSchema,
  isGatingSeverity,
  needsDecision,
  FINDING_STATUSES,
  findingDecisionsOutputJsonSchema,
  findingDecisionsOutputSchema,
  isUserComment,
  newBacklogItemInputSchema,
  newTaskInputSchema,
  parseFollowUps,
  parseFollowUpsReport,
  planListsFollowUps,
  parseMemories,
  MAX_MEMORIES_PER_TASK,
  MAX_MEMORY_CHARS,
  memoryBackfillOutputJsonSchema,
  memoryBackfillOutputSchema,
  memoryBackfillStatusSchema,
  memoryUpdateSchema,
  planAnswersOutputJsonSchema,
  planAnswersOutputSchema,
  planReviewOutputJsonSchema,
  planReviewOutputSchema,
  reorderReposInputSchema,
  repoInputSchema,
  repoScanInputSchema,
  repoUpdateSchema,
  reviewOutputJsonSchema,
  reviewOutputSchema,
  reviewRequestsSchema,
  myPullRequestsSchema,
  myPullRequestDetailSchema,
  mergePullRequestInputSchema,
  mergePullRequestResultSchema,
  searchQuerySchema,
  searchResultsSchema,
  SEVERITIES,
  settingsSchema,
  stagePermissionProfile,
  taskSchema,
  updateBacklogItemInputSchema,
  generalSettingsUpdateSchema,
  MAX_VOICE_COMMAND_CHARS,
  VOICE_MODEL_FILES,
  VOICE_MODEL_IDS,
  VOICE_MODELS,
  voiceCommandInputSchema,
  voiceDownloadInputSchema,
  voiceHotkeyLabel,
  voiceHotkeySchema,
  voiceStateSchema,
  type CiState,
  type TaskCi,
  originRef,
  repoRenameInputSchema,
  repoRelocateInputSchema,
} from "./domain.js";

const now = "2026-10-08T10:00:00.000Z";

const task = {
  id: "t1",
  title: "Fix login",
  origin: { kind: "jira-issue", key: "ABC-123", connectionId: "c1" },
  mode: null,
  prBranch: null,
  repoId: "r1",
  branch: "feature/abc-123-fix-login",
  baseBranch: null,
  localBranch: null,
  worktreePath: null,
  worktreeRemovedAt: null,
  inRepo: false,
  parallel: false,
  status: "needs-you",
  stage: "plan-review",
  gate: "plan-approval",
  error: null,
  triageMode: "intervene",
  agents: { planner: "a1", codeReviewers: ["a2", "a3"] },
  cli: "copilot",
  agentClis: { a2: "claude" },
  referenceRepoIds: ["r2"],
  deliveryTargets: ["push-branch", "open-pr", "jira-comment"],
  delivering: false,
  freeText: "",
  plan: null,
  summary: null,
  shortSummary: null,
  squashMessage: null,
  followUps: [],
  parentTaskId: null,
  subtasks: [],
  archivedAt: null,
  ci: null,
  createdAt: now,
  updatedAt: now,
};

describe("originRef", () => {
  it("is the Jira key for a Jira issue", () => {
    expect(originRef({ kind: "jira-issue", key: "ABC-1", connectionId: null })).toBe("ABC-1");
  });

  it("is owner/repo#number for a pull request", () => {
    const pr = { url: "https://github.com/acme/web/pull/7", owner: "acme", repo: "web", number: 7 };
    expect(originRef({ kind: "github-pr", ...pr, connectionId: null })).toBe("acme/web#7");
  });

  it("is owner/repo#number for a GitHub issue", () => {
    const issue = {
      url: "https://github.com/acme/web/issues/7",
      owner: "acme",
      repo: "web",
      number: 7,
    };
    expect(originRef({ kind: "github-issue", ...issue, connectionId: null })).toBe("acme/web#7");
  });
});

describe("ciNeedsYou", () => {
  const ci = (state: CiState): TaskCi => ({
    state,
    sha: "abc1234",
    host: "github.com",
    owner: "acme",
    repo: "web",
    checks: [],
    hint: null,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
  });

  it("is true for a done, listed task whose CI failed", () => {
    expect(ciNeedsYou({ status: "done", archivedAt: null, ci: ci("failed") })).toBe(true);
  });

  it("is false once archived, while running again, or when CI did not fail", () => {
    expect(ciNeedsYou({ status: "done", archivedAt: new Date(), ci: ci("failed") })).toBe(false);
    expect(ciNeedsYou({ status: "running", archivedAt: null, ci: ci("failed") })).toBe(false);
    expect(ciNeedsYou({ status: "done", archivedAt: null, ci: ci("passed") })).toBe(false);
    expect(ciNeedsYou({ status: "done", archivedAt: null, ci: ci("pending") })).toBe(false);
    expect(ciNeedsYou({ status: "done", archivedAt: null, ci: null })).toBe(false);
  });
});

describe("cliEnvFor", () => {
  it("returns the CLI's variables, or undefined when it sets none", () => {
    const repo = { cliEnv: { claude: { CLAUDE_CONFIG_DIR: "/b" }, copilot: {} } };
    expect(cliEnvFor(repo, "claude")).toEqual({ CLAUDE_CONFIG_DIR: "/b" });
    expect(cliEnvFor(repo, "copilot")).toBeUndefined();
    expect(cliEnvFor(repo, "opencode")).toBeUndefined();
  });
});

describe("cliCheckInputSchema", () => {
  it("does not send the test prompt unless asked", () => {
    expect(cliCheckInputSchema.parse({ cli: "claude", env: {} })).toEqual({
      cli: "claude",
      env: {},
      prompt: false,
    });
  });
});

describe("repoCliEnvChangeSchema", () => {
  it("accepts an unset-only change and rejects an empty or extra-keyed one", () => {
    expect(repoCliEnvChangeSchema.parse({ cli: "copilot", unset: ["A"] })).toEqual({
      cli: "copilot",
      unset: ["A"],
    });
    expect(repoCliEnvChangeSchema.safeParse({ cli: "copilot" }).success).toBe(false);
    expect(
      repoCliEnvChangeSchema.safeParse({ cli: "copilot", unset: ["A"], repoId: "r1" }).success,
    ).toBe(false);
  });
});

describe("mergeCliEnv", () => {
  it("adds and overwrites the set variables", () => {
    const cliEnv = { claude: { A: "1", B: "2" } };
    expect(
      mergeCliEnv(cliEnv, {
        cli: "claude",
        set: [
          { name: "A", value: "9" },
          { name: "C", value: "3" },
        ],
      }),
    ).toEqual({ claude: { A: "9", B: "2", C: "3" } });
  });

  it("removes the unset variables", () => {
    const cliEnv = { claude: { A: "1", B: "2" } };
    expect(mergeCliEnv(cliEnv, { cli: "claude", unset: ["A"] })).toEqual({
      claude: { B: "2" },
    });
  });

  it("keeps the other CLIs' objects as they were", () => {
    const cliEnv = { claude: { A: "1" }, copilot: { X: "1" } };
    const next = mergeCliEnv(cliEnv, { cli: "claude", set: [{ name: "A", value: "2" }] });
    expect(next.copilot).toBe(cliEnv.copilot);
  });

  it("drops the CLI when its last variable is unset", () => {
    const cliEnv = { claude: { A: "1" }, copilot: { X: "1" } };
    const next = mergeCliEnv(cliEnv, { cli: "claude", unset: ["A"] });
    expect(next).not.toHaveProperty("claude");
    expect(next).toEqual({ copilot: { X: "1" } });
  });

  it("leaves the CLI's variables equal when unsetting a missing name", () => {
    const cliEnv = { claude: { A: "1" } };
    const next = mergeCliEnv(cliEnv, { cli: "claude", unset: ["MISSING"] });
    expect(next.claude).toEqual({ A: "1" });
  });
});

describe("effectiveTrust", () => {
  const repo = (agentTrust: "locked" | "trusted" | "unrestricted") => ({
    agentTrust,
    trustProjectMcp: true,
    trustProjectHooks: true,
  });
  const pr = {
    kind: "github-pr",
    url: "https://github.com/a/b/pull/1",
    owner: "a",
    repo: "b",
    number: 1,
    connectionId: null,
  } as const;
  const free = { origin: { kind: "free-text" }, mode: null, prBranch: null } as const;

  it("runs a Locked repo's tasks Locked, never forced", () => {
    expect(effectiveTrust(repo("locked"), free)).toEqual(LOCKED_TRUST);
    expect(
      effectiveTrust(repo("locked"), { origin: pr, mode: "review", prBranch: "unchecked" }),
    ).toEqual(LOCKED_TRUST);
    expect(
      effectiveTrust(repo("locked"), { origin: pr, mode: "work", prBranch: "foreign" }),
    ).toEqual(LOCKED_TRUST);
  });

  it("forces Review PR tasks Locked", () => {
    for (const level of ["trusted", "unrestricted"] as const) {
      expect(
        effectiveTrust(repo(level), { origin: pr, mode: "review", prBranch: "owned" }),
      ).toEqual({
        ...LOCKED_TRUST,
        forced: true,
        forcedReason: "review",
      });
    }
  });

  it("forces work PR tasks Locked until their branch is known to be the user's", () => {
    expect(
      effectiveTrust(repo("trusted"), { origin: pr, mode: "work", prBranch: "unchecked" }),
    ).toMatchObject({ level: "locked", forced: true, forcedReason: "unchecked-branch" });
    expect(
      effectiveTrust(repo("unrestricted"), { origin: pr, mode: "work", prBranch: "foreign" }),
    ).toMatchObject({ level: "locked", forced: true, forcedReason: "foreign-branch" });
    expect(
      effectiveTrust(repo("trusted"), { origin: pr, mode: "work", prBranch: null }),
    ).toMatchObject({
      level: "locked",
      forcedReason: "unchecked-branch",
    });
  });

  it("runs an owned work PR at the repo's level", () => {
    expect(
      effectiveTrust(repo("trusted"), { origin: pr, mode: "work", prBranch: "owned" }),
    ).toEqual({
      level: "trusted",
      projectMcp: true,
      projectHooks: true,
      forced: false,
      forcedReason: null,
    });
  });

  it("runs other tasks at the repo's level, with the extras only under Trusted", () => {
    expect(effectiveTrust(repo("trusted"), free)).toMatchObject({
      level: "trusted",
      projectMcp: true,
    });
    expect(effectiveTrust({ ...repo("trusted"), trustProjectMcp: false }, free)).toMatchObject({
      projectMcp: false,
      projectHooks: true,
    });
    expect(effectiveTrust(repo("unrestricted"), free)).toEqual({
      level: "unrestricted",
      projectMcp: false,
      projectHooks: false,
      forced: false,
      forcedReason: null,
    });
  });
});

describe("taskSchema", () => {
  it("parses a task from JSON, reviving timestamps", () => {
    const parsed = taskSchema.parse(task);
    expect(parsed.createdAt).toEqual(new Date(now));
    expect(parsed.origin).toEqual({ kind: "jira-issue", key: "ABC-123", connectionId: "c1" });
  });

  it("parses a task's CI", () => {
    const ci = {
      state: "failed",
      sha: "abc1234def",
      host: "github.com",
      owner: "acme",
      repo: "web",
      checks: [
        {
          name: "test",
          kind: "check-run",
          id: 7,
          state: "failed",
          conclusion: "failure",
          url: "https://github.com/acme/web/runs/7",
        },
      ],
      hint: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
    };
    expect(taskSchema.parse({ ...task, ci }).ci).toEqual(ci);
    expect(taskSchema.safeParse({ ...task, ci: { ...ci, state: "red" } }).success).toBe(false);
  });

  it("rejects unknown statuses and bad Jira keys", () => {
    expect(taskSchema.safeParse({ ...task, status: "pending" }).success).toBe(false);
    expect(
      taskSchema.safeParse({
        ...task,
        origin: { kind: "jira-issue", key: "abc", connectionId: null },
      }).success,
    ).toBe(false);
  });

  it("requires a mode for PR tasks only", () => {
    const pr = {
      kind: "github-pr",
      url: "https://github.com/acme/web/pull/42",
      owner: "acme",
      repo: "web",
      number: 42,
      connectionId: null,
    };
    expect(taskSchema.safeParse({ ...task, origin: pr, mode: "review" }).success).toBe(true);
    expect(taskSchema.safeParse({ ...task, origin: pr, mode: null }).success).toBe(false);
    expect(taskSchema.safeParse({ ...task, mode: "work" }).success).toBe(false);
  });

  it("parses a GitHub issue origin, without a mode", () => {
    const issue = {
      kind: "github-issue",
      url: "https://github.com/acme/web/issues/7",
      owner: "acme",
      repo: "web",
      number: 7,
      connectionId: "c2",
    };
    expect(taskSchema.parse({ ...task, origin: issue }).origin).toEqual(issue);
    expect(taskSchema.safeParse({ ...task, origin: issue, mode: "work" }).success).toBe(false);
  });
});

describe("githubPrOriginSchema", () => {
  const pr = {
    kind: "github-pr",
    url: "https://github.com/acme/web/pull/42",
    owner: "acme",
    repo: "web",
    number: 42,
    connectionId: null,
  };

  it("parses a PR origin with and without a stack", () => {
    expect(githubPrOriginSchema.parse(pr)).toEqual(pr);
    const stacked = { ...pr, stack: { prs: [41, 42, 43] } };
    expect(githubPrOriginSchema.parse(stacked)).toEqual(stacked);
  });

  it("rejects a stack of fewer than 2 PRs", () => {
    expect(githubPrOriginSchema.safeParse({ ...pr, stack: { prs: [42] } }).success).toBe(false);
    expect(githubPrOriginSchema.safeParse({ ...pr, stack: { prs: [] } }).success).toBe(false);
  });
});

describe("newTaskInputSchema", () => {
  it("fills defaults", () => {
    expect(
      newTaskInputSchema.parse({
        origin: { kind: "free-text" },
        repoId: "r1",
        freeText: "Add dark mode",
      }),
    ).toEqual({
      origin: { kind: "free-text" },
      mode: null,
      repoId: "r1",
      freeText: "Add dark mode",
      agents: {},
      agentClis: {},
      referenceRepoIds: null,
      triageMode: "intervene",
      inRepo: false,
    });
  });

  it("takes reference repos, each once", () => {
    const base = { origin: { kind: "free-text" }, repoId: "r1", freeText: "x" };
    expect(newTaskInputSchema.parse({ ...base, referenceRepoIds: [] }).referenceRepoIds).toEqual(
      [],
    );
    expect(newTaskInputSchema.safeParse({ ...base, referenceRepoIds: ["r2", "r2"] }).success).toBe(
      false,
    );
  });

  it("requires a description for free-text tasks", () => {
    const result = newTaskInputSchema.safeParse({ origin: { kind: "free-text" }, repoId: "r1" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["freeText"]);
  });

  it("takes a start comment for GitHub issue tasks only", () => {
    const issue = {
      kind: "github-issue",
      url: "https://github.com/acme/web/issues/7",
      owner: "acme",
      repo: "web",
      number: 7,
      connectionId: null,
    };
    const startComment = { body: " Work has started. " };
    expect(
      newTaskInputSchema.parse({ origin: issue, repoId: "r1", startComment }).startComment,
    ).toEqual({ body: "Work has started." });
    const jira = newTaskInputSchema.safeParse({
      origin: { kind: "jira-issue", key: "ABC-1", connectionId: null },
      repoId: "r1",
      startComment,
    });
    expect(jira.success).toBe(false);
    expect(jira.error?.issues[0]?.path).toEqual(["startComment"]);
    expect(
      newTaskInputSchema.safeParse({ origin: issue, repoId: "r1", startComment: { body: " " } })
        .success,
    ).toBe(false);
  });

  it("assigns the issue to the user for GitHub issue tasks only", () => {
    const issue = {
      kind: "github-issue",
      url: "https://github.com/acme/web/issues/7",
      owner: "acme",
      repo: "web",
      number: 7,
      connectionId: null,
    };
    expect(
      newTaskInputSchema.parse({ origin: issue, repoId: "r1", assignToMe: true }).assignToMe,
    ).toBe(true);
    const freeText = newTaskInputSchema.safeParse({
      origin: { kind: "free-text" },
      freeText: "Fix it",
      repoId: "r1",
      assignToMe: true,
    });
    expect(freeText.success).toBe(false);
    expect(freeText.error?.issues[0]?.message).toBe("Only GitHub issue tasks can be assigned");
    expect(
      newTaskInputSchema.safeParse({
        origin: { kind: "free-text" },
        freeText: "Fix it",
        repoId: "r1",
        assignToMe: false,
      }).success,
    ).toBe(true);
  });
});

describe("repo backlog runner", () => {
  it("is not autonomous unless switched on", () => {
    expect(repoBacklogRunnerSchema.parse({}).autonomous).toBe(false);
    expect(repoBacklogRunnerSchema.parse({ autonomous: true }).autonomous).toBe(true);
  });

  it("takes an update that sets the switch, autonomy or both", () => {
    expect(repoBacklogRunnerUpdateSchema.parse({ autonomous: true })).toEqual({ autonomous: true });
    expect(repoBacklogRunnerUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(repoBacklogRunnerUpdateSchema.safeParse({}).success).toBe(false);
    expect(repoBacklogRunnerUpdateSchema.safeParse({ autonomous: "yes" }).success).toBe(false);
  });

  it("does not include remote issues unless switched on, and takes it as an update", () => {
    expect(repoBacklogRunnerSchema.parse({}).includeRemoteIssues).toBe(false);
    expect(repoBacklogRunnerUpdateSchema.parse({ includeRemoteIssues: true })).toEqual({
      includeRemoteIssues: true,
    });
  });
});

describe("in-repo tasks", () => {
  const pr = {
    kind: "github-pr",
    url: "https://github.com/acme/web/pull/7",
    owner: "acme",
    repo: "web",
    number: 7,
    connectionId: null,
  };

  it("default to a worktree", () => {
    const base = { origin: { kind: "free-text" }, freeText: "x" };
    expect(newTaskInputSchema.parse({ ...base, repoId: "r1" }).inRepo).toBe(false);
    expect(newBacklogItemInputSchema.parse(base).inRepo).toBe(false);
    expect(newTaskInputSchema.parse({ ...base, repoId: "r1", inRepo: true }).inRepo).toBe(true);
  });

  it("are refused for PR origins", () => {
    const task = newTaskInputSchema.safeParse({
      origin: pr,
      mode: "work",
      repoId: "r1",
      inRepo: true,
    });
    expect(task.success).toBe(false);
    expect(task.error?.issues[0]).toMatchObject({
      path: ["inRepo"],
      message: "PR tasks always use a worktree",
    });
    const item = newBacklogItemInputSchema.safeParse({ origin: pr, mode: "work", inRepo: true });
    expect(item.success).toBe(false);
    expect(item.error?.issues[0]?.path).toEqual(["inRepo"]);
    expect(newTaskInputSchema.safeParse({ origin: pr, mode: "work", repoId: "r1" }).success).toBe(
      true,
    );
  });
});

describe("parallel inputs", () => {
  const pr = {
    kind: "github-pr",
    url: "https://github.com/acme/web/pull/7",
    owner: "acme",
    repo: "web",
    number: 7,
    connectionId: null,
  };
  const jira = { kind: "jira-issue", key: "ABC-1", connectionId: null };
  const issue = { ...pr, kind: "github-issue", url: "https://github.com/acme/web/issues/7" };

  it("are taken for GitHub PR tasks and backlog items", () => {
    expect(
      newTaskInputSchema.parse({ origin: pr, mode: "work", repoId: "r1", parallel: true }).parallel,
    ).toBe(true);
    expect(
      newBacklogItemInputSchema.parse({ origin: pr, mode: "work", parallel: true }).parallel,
    ).toBe(true);
  });

  it("are taken for Jira and GitHub issue tasks and backlog items", () => {
    for (const origin of [jira, issue]) {
      expect(newTaskInputSchema.parse({ origin, repoId: "r1", parallel: true }).parallel).toBe(
        true,
      );
      expect(newBacklogItemInputSchema.parse({ origin, parallel: true }).parallel).toBe(true);
    }
  });

  it("are refused for free-text origins", () => {
    const freeText = { origin: { kind: "free-text" }, freeText: "Fix it", repoId: "r1" };
    const task = newTaskInputSchema.safeParse({ ...freeText, parallel: true });
    expect(task.success).toBe(false);
    expect(task.error?.issues[0]?.path).toEqual(["parallel"]);
    expect(task.error?.issues[0]?.message).toBe(
      "Only PR and issue tasks can run alongside another task",
    );

    const item = newBacklogItemInputSchema.safeParse({
      origin: { kind: "free-text" },
      freeText: "Fix it",
      parallel: true,
    });
    expect(item.success).toBe(false);
    expect(item.error?.issues[0]?.path).toEqual(["parallel"]);
  });

  it("are omitted unless given, and false is accepted for any origin", () => {
    expect(
      newTaskInputSchema.parse({ origin: pr, mode: "work", repoId: "r1" }).parallel,
    ).toBeUndefined();
    expect(
      newTaskInputSchema.safeParse({
        origin: { kind: "free-text" },
        freeText: "Fix it",
        repoId: "r1",
        parallel: false,
      }).success,
    ).toBe(true);
    expect(
      newBacklogItemInputSchema.safeParse({
        origin: { kind: "free-text" },
        freeText: "Fix it",
        parallel: false,
      }).success,
    ).toBe(true);
  });
});

describe("backlog item inputs", () => {
  it("leave stackSiblings out unless given", () => {
    const base = {
      origin: {
        kind: "github-pr",
        url: "https://github.com/acme/web/pull/7",
        owner: "acme",
        repo: "web",
        number: 7,
        connectionId: null,
      },
      mode: "review",
    };
    expect(newBacklogItemInputSchema.parse(base).stackSiblings).toBeUndefined();
    expect(newBacklogItemInputSchema.parse({ ...base, stackSiblings: false }).stackSiblings).toBe(
      false,
    );
  });

  it("follow the repo's reference repos unless given, each once", () => {
    const base = { origin: { kind: "free-text" }, freeText: "x" };
    expect(newBacklogItemInputSchema.parse(base).referenceRepoIds).toBeNull();
    expect(newBacklogItemInputSchema.parse({ ...base, referenceRepoIds: ["r2"] })).toMatchObject({
      referenceRepoIds: ["r2"],
    });
    expect(
      newBacklogItemInputSchema.safeParse({ ...base, referenceRepoIds: ["r2", "r2"] }).success,
    ).toBe(false);

    expect(updateBacklogItemInputSchema.parse({})).not.toHaveProperty("referenceRepoIds");
    expect(updateBacklogItemInputSchema.parse({ referenceRepoIds: null }).referenceRepoIds).toBe(
      null,
    );
    expect(updateBacklogItemInputSchema.safeParse({ referenceRepoIds: ["r2", "r2"] }).success).toBe(
      false,
    );
  });
});

describe("findingSchema", () => {
  const finding = {
    id: "f1",
    taskId: "t1",
    runId: null,
    stepId: null,
    reviewerAgentId: "a2",
    severity: "high",
    tags: ["security"],
    file: "src/auth.ts",
    lineStart: 10,
    lineEnd: 12,
    title: "Token logged",
    explanation: "The token is written to stdout.",
    suggestedFix: null,
    status: "open",
    mergedIntoId: null,
    round: 0,
    createdAt: now,
    updatedAt: now,
  };

  it("accepts a valid finding and rejects an inverted line range", () => {
    expect(findingSchema.safeParse(finding).success).toBe(true);
    expect(findingSchema.safeParse({ ...finding, lineEnd: 9 }).success).toBe(false);
    expect(findingSchema.safeParse({ ...finding, severity: "blocker" }).success).toBe(false);
  });

  it("gates on critical and high only", () => {
    expect(["critical", "high", "medium", "low"].map((s) => isGatingSeverity(s as never))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("needs a decision only while open and Medium or worse", () => {
    for (const status of FINDING_STATUSES) {
      expect(
        (["critical", "high", "medium", "low"] as const).map((severity) =>
          needsDecision({ severity, status }),
        ),
      ).toEqual(status === "open" ? [true, true, true, false] : [false, false, false, false]);
    }
  });
});

describe("diff comments", () => {
  const comment = {
    file: "src/a.ts",
    lineStart: 3,
    lineEnd: 5,
    hunk: "@@ -3,2 +3,3 @@\n a\n+b\n c",
    body: "  Rename this.  ",
  };

  it("accepts a valid comment and trims its body", () => {
    expect(diffCommentInputSchema.parse(comment)).toEqual({ ...comment, body: "Rename this." });
  });

  it("takes an optional severity", () => {
    expect(diffCommentInputSchema.parse(comment).severity).toBeUndefined();
    for (const severity of SEVERITIES) {
      expect(diffCommentInputSchema.parse({ ...comment, severity }).severity).toBe(severity);
    }
    expect(diffCommentInputSchema.safeParse({ ...comment, severity: "blocker" }).success).toBe(
      false,
    );
  });

  it("rejects an empty or whitespace-only body", () => {
    expect(diffCommentInputSchema.safeParse({ ...comment, body: "" }).success).toBe(false);
    expect(diffCommentInputSchema.safeParse({ ...comment, body: "   " }).success).toBe(false);
  });

  it("rejects a line range that ends before it starts", () => {
    const result = diffCommentInputSchema.safeParse({ ...comment, lineStart: 5, lineEnd: 3 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["lineEnd"]);
  });

  it("accepts null lines", () => {
    expect(
      diffCommentInputSchema.parse({ ...comment, lineStart: null, lineEnd: null }),
    ).toMatchObject({ lineStart: null, lineEnd: null });
    expect(diffCommentInputSchema.safeParse({ ...comment, lineStart: null }).success).toBe(true);
  });

  it("requires at least one comment in a batch", () => {
    expect(diffCommentsInputSchema.safeParse({ comments: [] }).success).toBe(false);
    expect(diffCommentsInputSchema.safeParse({ comments: [comment] }).success).toBe(true);
  });
});

describe("isUserComment", () => {
  it("is true only when the finding has neither a step nor a reviewer", () => {
    expect(isUserComment({ stepId: null, reviewerAgentId: null })).toBe(true);
    expect(isUserComment({ stepId: "s1", reviewerAgentId: null })).toBe(false);
    expect(isUserComment({ stepId: null, reviewerAgentId: "a2" })).toBe(false);
    expect(isUserComment({ stepId: "s1", reviewerAgentId: "a2" })).toBe(false);
  });
});

describe("grillQuestionSchema", () => {
  it("carries needsHuman and who answered", () => {
    const q = grillQuestionSchema.parse({
      id: "q1",
      taskId: "t1",
      runId: null,
      stepId: null,
      askedByAgentId: "a2",
      question: "Keep the old endpoint?",
      needsHuman: true,
      answer: "Yes, for one release",
      answeredBy: "user",
      createdAt: now,
      answeredAt: now,
    });
    expect(q.needsHuman).toBe(true);
    expect(q.answeredAt).toBeInstanceOf(Date);
  });
});

describe("settings and inputs", () => {
  it("defaults settings", () => {
    expect(settingsSchema.parse({})).toEqual({
      roleDefaults: {},
      maxTasksPerRepo: 3,
      backlogRunner: true,
      maxBacklogTasksPerRepo: 1,
      stopBacklogOnNeedsYou: true,
      githubIssuesRefreshSeconds: 60,
      voiceModel: "moonshine-tiny-en",
      voiceHotkey: null,
    });
    expect(settingsSchema.safeParse({ maxTasksPerRepo: 0 }).success).toBe(false);
    expect(settingsSchema.safeParse({ githubIssuesRefreshSeconds: 14 }).success).toBe(false);
    expect(settingsSchema.safeParse({ githubIssuesRefreshSeconds: 3601 }).success).toBe(false);
  });

  it("takes a known voice model only", () => {
    expect(settingsSchema.parse({ voiceModel: "whisper-small" }).voiceModel).toBe("whisper-small");
    expect(settingsSchema.safeParse({ voiceModel: "whisper-huge" }).success).toBe(false);
    expect(generalSettingsUpdateSchema.parse({ voiceModel: "whisper-small" })).toEqual({
      voiceModel: "whisper-small",
    });
    expect(generalSettingsUpdateSchema.safeParse({ voiceModel: "nope" }).success).toBe(false);
  });

  const hotkey = (
    code: string,
    mods: Partial<Record<"ctrl" | "alt" | "shift" | "meta", boolean>> = {},
  ) => ({
    code,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    ...mods,
  });
  const RESERVED = "That key is reserved by the browser or the app";

  it("takes a hold-to-talk key from the allow-list, with a modifier unless it is an F-key", () => {
    expect(voiceHotkeySchema.safeParse(hotkey("F9")).success).toBe(true);
    expect(voiceHotkeySchema.safeParse(hotkey("F24", { shift: true })).success).toBe(true);
    expect(voiceHotkeySchema.safeParse(hotkey("KeyP", { ctrl: true, alt: true })).success).toBe(
      true,
    );
    expect(voiceHotkeySchema.safeParse(hotkey("Digit5", { alt: true })).success).toBe(true);
    expect(voiceHotkeySchema.safeParse(hotkey("F25")).success).toBe(false);
    expect(voiceHotkeySchema.safeParse(hotkey("Escape", { ctrl: true })).success).toBe(false);
    expect(voiceHotkeySchema.safeParse(hotkey("Slash", { ctrl: true })).success).toBe(false);
    for (const bare of [hotkey("KeyP"), hotkey("Space"), hotkey("KeyP", { shift: true })]) {
      const parsed = voiceHotkeySchema.safeParse(bare);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe(
        "Add Ctrl, Alt or ⌘ to letters, digits and Space",
      );
    }
    expect(settingsSchema.parse({}).voiceHotkey).toBeNull();
    expect(settingsSchema.parse({ voiceHotkey: hotkey("F9") }).voiceHotkey).toEqual(hotkey("F9"));
    expect(generalSettingsUpdateSchema.parse({ voiceHotkey: null })).toEqual({ voiceHotkey: null });
    expect(generalSettingsUpdateSchema.safeParse({ voiceHotkey: hotkey("KeyP") }).success).toBe(
      false,
    );
  });

  it("rejects reserved hold-to-talk chords", () => {
    for (const chord of [
      hotkey("KeyW", { ctrl: true }),
      hotkey("KeyQ", { meta: true }),
      hotkey("KeyR", { ctrl: true, shift: true }),
      hotkey("KeyI", { ctrl: true, shift: true }),
      hotkey("KeyI", { alt: true, meta: true }),
      hotkey("KeyC", { ctrl: true }),
      hotkey("KeyS", { ctrl: true }),
      hotkey("KeyS", { meta: true }),
      hotkey("KeyS", { ctrl: true, shift: true }),
      hotkey("KeyK", { ctrl: true }),
      hotkey("F11"),
      hotkey("F12"),
      hotkey("F4", { alt: true }),
    ]) {
      const parsed = voiceHotkeySchema.safeParse(chord);
      expect(parsed.success, JSON.stringify(chord)).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([RESERVED]);
    }
    for (const chord of [
      hotkey("KeyW", { ctrl: true, alt: true }),
      hotkey("KeyS", { ctrl: true, alt: true }),
      hotkey("KeyK", { ctrl: true, alt: true }),
      hotkey("Space", { ctrl: true, alt: true }),
      hotkey("F9"),
      hotkey("Space", { ctrl: true, shift: true }),
    ]) {
      expect(voiceHotkeySchema.safeParse(chord).success, JSON.stringify(chord)).toBe(true);
    }
  });

  it("labels a hold-to-talk key", () => {
    expect(voiceHotkeyLabel(hotkey("Space", { ctrl: true, alt: true }), false)).toBe(
      "Ctrl Alt Space",
    );
    expect(voiceHotkeyLabel(hotkey("Space", { alt: true, meta: true }), true)).toBe("⌥⌘Space");
    expect(voiceHotkeyLabel(hotkey("KeyP", { ctrl: true, shift: true }), false)).toBe(
      "Ctrl Shift P",
    );
    expect(voiceHotkeyLabel(hotkey("Digit1", { meta: true }), false)).toBe("Meta 1");
    expect(voiceHotkeyLabel(hotkey("F9"), true)).toBe("F9");
  });

  it("lists every file a voice model's kind needs", () => {
    expect(VOICE_MODEL_IDS).toContain("moonshine-tiny-en");
    for (const id of VOICE_MODEL_IDS) {
      const model = VOICE_MODELS[id];
      expect(Object.keys(model.files).sort()).toEqual([...VOICE_MODEL_FILES[model.kind]].sort());
      for (const file of Object.values(model.files)) expect(file).toMatch(/\S/);
      expect(model.archive).toMatch(/^sherpa-onnx-/);
    }
  });

  it("downloads a known voice model only", () => {
    expect(voiceDownloadInputSchema.parse({ model: "whisper-small" })).toEqual({
      model: "whisper-small",
    });
    expect(voiceDownloadInputSchema.safeParse({ model: "whisper-huge" }).success).toBe(false);
    expect(voiceDownloadInputSchema.safeParse({}).success).toBe(false);
  });

  it("trims and caps a voice command", () => {
    expect(voiceCommandInputSchema.parse({ repoId: "r1", text: "  confirm " })).toEqual({
      repoId: "r1",
      text: "confirm",
    });
    expect(voiceCommandInputSchema.safeParse({ repoId: "r1", text: "   " }).success).toBe(false);
    expect(voiceCommandInputSchema.safeParse({ repoId: "", text: "hi" }).success).toBe(false);
    const long = "x".repeat(MAX_VOICE_COMMAND_CHARS + 1);
    expect(voiceCommandInputSchema.safeParse({ repoId: "r1", text: long }).success).toBe(false);
  });

  it("takes the sending client and its open task with a voice command", () => {
    expect(
      voiceCommandInputSchema.parse({ repoId: "r1", text: "hi", clientId: "c1", taskId: "t1" }),
    ).toEqual({ repoId: "r1", text: "hi", clientId: "c1", taskId: "t1" });
    const post = (extra: object) =>
      voiceCommandInputSchema.safeParse({ repoId: "r1", text: "hi", ...extra }).success;
    expect(post({ clientId: "" })).toBe(false);
    expect(post({ clientId: "c".repeat(101) })).toBe(false);
    expect(post({ taskId: "" })).toBe(false);
  });

  it("takes Discover and its open exploration with a voice command", () => {
    expect(
      voiceCommandInputSchema.parse({
        repoId: "r1",
        text: "hi",
        discover: true,
        explorationId: "e1",
      }),
    ).toEqual({ repoId: "r1", text: "hi", discover: true, explorationId: "e1" });
    expect(
      voiceCommandInputSchema.safeParse({ repoId: "r1", text: "hi", explorationId: "" }).success,
    ).toBe(false);
  });

  it("parses the voice state's client and UI actions, and refuses an unknown action", () => {
    const state = {
      busy: false,
      repoId: "r1",
      transcript: "go home",
      activity: null,
      reply: null,
      error: null,
      draft: null,
      created: null,
      clientId: "c1",
      actions: [
        { id: "a1", kind: "show-grid" },
        { id: "a2", kind: "select-repo", repoId: "r2" },
        { id: "a3", kind: "open-chat" },
        { id: "a4", kind: "open-task", taskId: "t1" },
      ],
    };
    expect(voiceStateSchema.parse(state)).toEqual(state);
    expect(
      voiceStateSchema.safeParse({ ...state, actions: [{ id: "a5", kind: "explode" }] }).success,
    ).toBe(false);
    expect(
      voiceStateSchema.safeParse({ ...state, actions: [{ id: "a6", kind: "select-repo" }] })
        .success,
    ).toBe(false);
  });

  it("leaves repo check commands unset so they can be suggested", () => {
    expect(repoInputSchema.parse({ path: " /code/app " })).toEqual({ path: "/code/app" });
    expect(repoInputSchema.parse({ path: "/code/app", checkCommands: [] }).checkCommands).toEqual(
      [],
    );
  });

  it("accepts repo setup commands and rejects blank ones", () => {
    expect(repoInputSchema.parse({ path: "/code/app", setupCommands: [" npm ci "] })).toEqual({
      path: "/code/app",
      setupCommands: ["npm ci"],
    });
    expect(repoUpdateSchema.parse({ setupCommands: [] })).toEqual({ setupCommands: [] });
    expect(repoUpdateSchema.safeParse({ setupCommands: ["  "] }).success).toBe(false);
    expect(repoInputSchema.safeParse({ path: "/code/app", setupCommands: [""] }).success).toBe(
      false,
    );
  });

  it("trims repo run commands and rejects blank ones", () => {
    expect(repoUpdateSchema.parse({ runCommands: [" pnpm dev "] })).toEqual({
      runCommands: ["pnpm dev"],
    });
    expect(repoUpdateSchema.parse({ runCommands: [] })).toEqual({ runCommands: [] });
    expect(repoUpdateSchema.safeParse({ runCommands: ["  "] }).success).toBe(false);
  });

  it("keeps repo environment values as typed and rejects bad names", () => {
    expect(repoUpdateSchema.parse({ cliEnv: { claude: { A: "  spaced ", B: "" } } })).toEqual({
      cliEnv: { claude: { A: "  spaced ", B: "" } },
    });
    for (const name of ["1A", "A-B", ""]) {
      expect(repoUpdateSchema.safeParse({ cliEnv: { claude: { [name]: "x" } } }).success).toBe(
        false,
      );
    }
    expect(repoUpdateSchema.safeParse({ cliEnv: { codex: { A: "x" } } }).success).toBe(false);
    expect(
      repoUpdateSchema.safeParse({ cliEnv: { claude: { A: "a" + String.fromCharCode(0) } } })
        .success,
    ).toBe(false);
  });

  it("accepts a repo's default CLI and rejects unknown ones", () => {
    expect(repoUpdateSchema.parse({ defaultCli: "copilot" })).toEqual({ defaultCli: "copilot" });
    expect(repoUpdateSchema.safeParse({ defaultCli: "codex" }).success).toBe(false);
  });

  it("accepts a repo's reference repos once each", () => {
    expect(repoUpdateSchema.parse({ referenceRepoIds: ["a", "b"] })).toEqual({
      referenceRepoIds: ["a", "b"],
    });
    expect(repoUpdateSchema.parse({ referenceRepoIds: [] })).toEqual({ referenceRepoIds: [] });
    expect(repoUpdateSchema.safeParse({ referenceRepoIds: ["a", "a"] }).success).toBe(false);
    expect(repoUpdateSchema.safeParse({ referenceRepoIds: [""] }).success).toBe(false);
  });

  it("accepts a repo's default origin and rejects unknown ones", () => {
    expect(repoUpdateSchema.parse({ defaultOrigin: "github-pr" })).toEqual({
      defaultOrigin: "github-pr",
    });
    expect(repoUpdateSchema.safeParse({ defaultOrigin: "email" }).success).toBe(false);
  });

  it("accepts a repo's in-repo default", () => {
    expect(repoUpdateSchema.parse({ defaultInRepo: true })).toEqual({ defaultInRepo: true });
    expect(repoUpdateSchema.safeParse({ defaultInRepo: "yes" }).success).toBe(false);
  });

  it("accepts a repo's backlog cap, or null to clear it, and rejects others", () => {
    expect(repoUpdateSchema.parse({ maxBacklogTasks: 3 })).toEqual({ maxBacklogTasks: 3 });
    expect(repoUpdateSchema.parse({ maxBacklogTasks: null })).toEqual({ maxBacklogTasks: null });
    for (const maxBacklogTasks of [0, 21, 1.5]) {
      expect(repoUpdateSchema.safeParse({ maxBacklogTasks }).success).toBe(false);
    }
  });

  it("accepts a repo's Jira project key, or null to clear it, and rejects others", () => {
    for (const jiraProject of ["ABC", "A1_B", null]) {
      expect(repoUpdateSchema.parse({ jiraProject })).toEqual({ jiraProject });
    }
    for (const jiraProject of ["abc", "1AB", "AB-1"]) {
      expect(repoUpdateSchema.safeParse({ jiraProject }).success).toBe(false);
    }
  });

  it("accepts a repo's default branch and rejects names git would misread", () => {
    expect(repoUpdateSchema.parse({ defaultBranch: "develop" })).toEqual({
      defaultBranch: "develop",
    });
    expect(repoUpdateSchema.parse({ defaultBranch: " release/2026 " })).toEqual({
      defaultBranch: "release/2026",
    });
    for (const defaultBranch of [
      "",
      "  ",
      "-x",
      "/x",
      "x/",
      "a..b",
      "has space",
      "a:b",
      "a~1",
      "a^",
      "a?",
      "a*",
      "a[b",
      "a\\b",
      "x.lock",
      "refs/heads/main",
    ]) {
      expect(repoUpdateSchema.safeParse({ defaultBranch }).success).toBe(false);
    }
  });

  it("uses a repo's own backlog cap over the global one", () => {
    const general = { maxBacklogTasksPerRepo: 2 };
    expect(backlogCapFor({ maxBacklogTasks: 5 }, general)).toBe(5);
    expect(backlogCapFor({ maxBacklogTasks: null }, general)).toBe(2);
    expect(backlogCapFor(undefined, general)).toBe(2);
  });

  it("accepts a repo's favourite flag", () => {
    expect(repoUpdateSchema.parse({ favorite: true })).toEqual({ favorite: true });
    expect(repoUpdateSchema.parse({ watchCi: false })).toEqual({ watchCi: false });
    expect(repoUpdateSchema.parse({ agentTrust: "trusted", trustProjectMcp: true })).toEqual({
      agentTrust: "trusted",
      trustProjectMcp: true,
    });
    expect(repoUpdateSchema.safeParse({ agentTrust: "yolo" }).success).toBe(false);
    expect(repoUpdateSchema.safeParse({ favorite: "yes" }).success).toBe(false);
  });

  it("rejects a repo order that lists a repo twice", () => {
    expect(reorderReposInputSchema.safeParse({ ids: ["a", "b"] }).success).toBe(true);
    expect(reorderReposInputSchema.safeParse({ ids: ["a", "a"] }).success).toBe(false);
  });

  it("defaults the repo scan depth", () => {
    expect(repoScanInputSchema.parse({ root: "/code" })).toEqual({ root: "/code", maxDepth: 3 });
    expect(repoScanInputSchema.safeParse({ root: "/code", maxDepth: 99 }).success).toBe(false);
  });
});

describe("connectionViewSchema", () => {
  const view = {
    id: "c1",
    name: "acme.ghe.com",
    kind: "github",
    baseUrl: "https://acme.ghe.com",
    authMeta: {},
    hasToken: true,
    createdAt: now,
    updatedAt: now,
  };

  it("exposes hasToken and rejects any extra field", () => {
    expect(connectionViewSchema.parse(view).hasToken).toBe(true);
    expect(connectionViewSchema.safeParse({ ...view, token: "secret" }).success).toBe(false);
    expect(connectionViewSchema.safeParse({ ...view, tokenSet: true }).success).toBe(false);
  });
});

describe("reviewRequestsSchema", () => {
  const pr = {
    host: "acme.ghe.com",
    owner: "acme",
    repo: "shop",
    number: 42,
    title: "Round invoice totals once",
    url: "https://acme.ghe.com/acme/shop/pull/42",
    author: null,
    updatedAt: now,
    reviewDecision: null,
    repoId: null,
    connectionId: null,
  };

  it("coerces dates and allows a null author and decision", () => {
    const parsed = reviewRequestsSchema.parse({
      pullRequests: [pr, { ...pr, author: "kari", reviewDecision: "changes-requested" }],
      errors: [{ host: "github.com", message: "github.com: token rejected" }],
    });
    expect(parsed.pullRequests[0]!.updatedAt).toEqual(new Date(now));
    expect(parsed.pullRequests[0]!.reviewDecision).toBeNull();
    expect(parsed.pullRequests[1]!.reviewDecision).toBe("changes-requested");
    expect(parsed.errors).toHaveLength(1);
  });

  it("keeps the registered repo and the host's connection", () => {
    const parsed = reviewRequestsSchema.parse({
      pullRequests: [{ ...pr, repoId: "r1", connectionId: "c2" }],
      errors: [],
    });
    expect(parsed.pullRequests[0]!.repoId).toBe("r1");
    expect(parsed.pullRequests[0]!.connectionId).toBe("c2");
  });

  it("rejects an unknown decision", () => {
    const parsed = reviewRequestsSchema.safeParse({
      pullRequests: [{ ...pr, reviewDecision: "APPROVED" }],
      errors: [],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("myPullRequestsSchema", () => {
  const pr = {
    host: "acme.ghe.com",
    owner: "acme",
    repo: "shop",
    number: 42,
    title: "Round invoice totals once",
    url: "https://acme.ghe.com/acme/shop/pull/42",
    updatedAt: now,
    draft: true,
    reviewDecision: "approved",
    reviewers: [{ login: "kari", name: "Kari Nordmann", state: "approved" }],
    checks: "pending",
    activityAt: "2026-10-02T10:00:00Z",
    headSha: "abc123",
    repoId: "r1",
    connectionId: null,
  };
  const parse = (row: Record<string, unknown>) =>
    myPullRequestsSchema.safeParse({ pullRequests: [row], errors: [] });

  it("parses a row with its draft flag, decision, checks and activity", () => {
    const parsed = myPullRequestsSchema.parse({
      pullRequests: [pr, { ...pr, reviewDecision: null, checks: null, activityAt: null }],
      errors: [{ host: "github.com", message: "github.com: token rejected" }],
    });
    expect(parsed.pullRequests[0]!.updatedAt).toEqual(new Date(now));
    expect(parsed.pullRequests[0]).toMatchObject({
      draft: true,
      reviewDecision: "approved",
      checks: "pending",
      activityAt: "2026-10-02T10:00:00Z",
    });
    expect(parsed.pullRequests[1]).toMatchObject({ reviewDecision: null, checks: null });
  });

  it("rejects an unknown decision or checks state", () => {
    expect(parse({ ...pr, reviewDecision: "APPROVED" }).success).toBe(false);
    expect(parse({ ...pr, checks: "skipped" }).success).toBe(false);
    expect(
      parse({ ...pr, reviewers: [{ login: "kari", name: null, state: "dismissed" }] }).success,
    ).toBe(false);
  });
});

describe("myPullRequestDetailSchema", () => {
  const detail = {
    url: "https://github.com/acme/shop/pull/42",
    title: "Round invoice totals once",
    base: "main",
    head: "feature/round",
    headSha: "abc123",
    draft: false,
    reviewDecision: "review-required",
    reviewers: [{ login: "ola", name: null, state: "changes-requested" }],
    mergeable: null,
    mergeMethods: ["squash"],
    checks: [
      { name: "test", kind: "check-run", id: 1, state: "passed", conclusion: "success", url: null },
    ],
    checksHint: null,
    conversation: [
      {
        id: 7,
        kind: "review",
        author: "kari",
        body: "Looks good",
        createdAt: now,
        reviewState: "APPROVED",
        url: "https://github.com/acme/shop/pull/42#pullrequestreview-7",
      },
    ],
    threads: [],
  };

  it("parses a pull request's status, checks and conversation", () => {
    const parsed = myPullRequestDetailSchema.parse(detail);
    expect(parsed.mergeMethods).toEqual(["squash"]);
    expect(parsed.conversation[0]!.createdAt).toEqual(new Date(now));
    expect(parsed.reviewers).toEqual([{ login: "ola", name: null, state: "changes-requested" }]);
  });

  it("rejects no merge methods, an unknown one and an unknown decision", () => {
    expect(myPullRequestDetailSchema.safeParse({ ...detail, mergeMethods: [] }).success).toBe(
      false,
    );
    expect(
      myPullRequestDetailSchema.safeParse({ ...detail, mergeMethods: ["fast-forward"] }).success,
    ).toBe(false);
    expect(
      myPullRequestDetailSchema.safeParse({ ...detail, reviewDecision: "commented" }).success,
    ).toBe(false);
  });
});

describe("merge pull request schemas", () => {
  it("needs a link, a known method and a head sha", () => {
    const input = { url: "https://github.com/acme/shop/pull/42", method: "rebase", sha: "abc" };
    expect(mergePullRequestInputSchema.parse(input)).toEqual(input);
    expect(mergePullRequestInputSchema.safeParse({ ...input, method: "ff" }).success).toBe(false);
    expect(mergePullRequestInputSchema.safeParse({ ...input, sha: " " }).success).toBe(false);
  });

  it("carries the merge commit and the finished tasks", () => {
    expect(
      mergePullRequestResultSchema.parse({ sha: "m1", merged: true, finishedTaskIds: ["t1"] }),
    ).toEqual({ sha: "m1", merged: true, finishedTaskIds: ["t1"] });
  });
});

describe("assignedIssuesSchema", () => {
  const issue = {
    host: "acme.ghe.com",
    owner: "acme",
    repo: "shop",
    number: 7,
    title: "Totals drift by a cent",
    url: "https://acme.ghe.com/acme/shop/issues/7",
    author: null,
    updatedAt: now,
    repoId: "r1",
    connectionId: "c1",
  };

  it("coerces dates, allows a null author and keeps errors", () => {
    const parsed = assignedIssuesSchema.parse({
      issues: [issue, { ...issue, number: 8, author: "kari" }],
      errors: [{ host: "github.com", message: "github.com: token rejected" }],
    });
    expect(parsed.issues[0]!.updatedAt).toEqual(new Date(now));
    expect(parsed.issues[0]!.author).toBeNull();
    expect(parsed.issues[1]!.author).toBe("kari");
    expect(parsed.errors).toEqual([{ host: "github.com", message: "github.com: token rejected" }]);
    expect(parsed.issues[0]!.repoId).toBe("r1");
    expect(parsed.issues[0]!.connectionId).toBe("c1");
  });

  it("allows an unregistered repo and no connection", () => {
    const parsed = assignedIssuesSchema.parse({
      issues: [{ ...issue, repoId: null, connectionId: null }],
      errors: [],
    });
    expect(parsed.issues[0]!.repoId).toBeNull();
    expect(parsed.issues[0]!.connectionId).toBeNull();
  });
});

describe("repoIssuesSchema", () => {
  it("parses a repo's issues with their assignees", () => {
    const parsed = repoIssuesSchema.parse({
      issues: [
        {
          host: "github.com",
          owner: "acme",
          repo: "shop",
          number: 7,
          title: "Totals drift by a cent",
          url: "https://github.com/acme/shop/issues/7",
          author: "kari",
          updatedAt: now,
          repoId: "r1",
          connectionId: "c1",
          assignees: ["ola"],
          labels: ["bug"],
          excerpt: "Rounding happens per line.",
        },
      ],
      errors: [],
    });
    expect(parsed.issues[0]!.assignees).toEqual(["ola"]);
    expect(parsed.issues[0]!.labels).toEqual(["bug"]);
    expect(parsed.issues[0]!.updatedAt).toEqual(new Date(now));
    expect(repoIssuesSchema.safeParse({ issues: [{}], errors: [] }).success).toBe(false);
  });
});

describe("connectionInputSchema", () => {
  const github = { name: "github.com", kind: "github", baseUrl: "https://github.com" };

  it("defaults authMeta and accepts an optional token", () => {
    expect(connectionInputSchema.parse(github)).toEqual({ ...github, authMeta: {} });
    expect(connectionInputSchema.parse({ ...github, token: " t " }).token).toBe("t");
    expect(connectionInputSchema.safeParse({ ...github, token: " " }).success).toBe(false);
  });

  it("requires the account email for Jira", () => {
    const jira = { name: "acme", kind: "jira", baseUrl: "https://acme.atlassian.net" };
    expect(connectionInputSchema.safeParse(jira).success).toBe(false);
    expect(
      connectionInputSchema.safeParse({ ...jira, authMeta: { email: "not-an-email" } }).success,
    ).toBe(false);
    expect(
      connectionInputSchema.safeParse({ ...jira, authMeta: { email: "me@acme.test" } }).success,
    ).toBe(true);
  });
});

describe("agents", () => {
  it("only lets the Implement stage edit", () => {
    expect(stagePermissionProfile("implement")).toBe("implement");
    for (const stage of ["inform", "plan-review", "code-review", "summarize"] as const) {
      expect(stagePermissionProfile(stage)).toBe("read-only");
    }
    expect(stagePermissionProfile(ROLE_STAGES.codeReviewers)).toBe("read-only");
  });

  it("accepts partial agent updates and rejects blank permission rules", () => {
    expect(agentUpdateSchema.parse({ models: { copilot: "gpt-5" } })).toEqual({
      models: { copilot: "gpt-5" },
    });
    expect(
      agentUpdateSchema.safeParse({ permissionOverrides: { claude: { allow: [" "] } } }).success,
    ).toBe(false);
    expect(agentUpdateSchema.safeParse({ models: { codex: "o3" } }).success).toBe(false);
    expect(
      agentUpdateSchema.parse({ models: { opencode: "anthropic/claude-sonnet-5-5" } }),
    ).toEqual({ models: { opencode: "anthropic/claude-sonnet-5-5" } });
  });

  it("accepts each CLI's own effort levels and rejects others", () => {
    expect(agentUpdateSchema.parse({ efforts: { claude: " low " } })).toEqual({
      efforts: { claude: "low" },
    });
    expect(agentUpdateSchema.parse({ efforts: { copilot: "xhigh" } })).toEqual({
      efforts: { copilot: "xhigh" },
    });
    const turbo = agentUpdateSchema.safeParse({ efforts: { claude: "turbo" } });
    expect(turbo.success).toBe(false);
    expect(turbo.error?.issues[0]?.message).toMatch(/Allowed: low, medium, high, xhigh, max/);
    // OpenCode has no effort setting, so no level is valid for it.
    expect(AGENT_EFFORT_LEVELS.opencode).toEqual([]);
    expect(agentUpdateSchema.safeParse({ efforts: { opencode: "low" } }).success).toBe(false);
    expect(agentInputSchema.parse({ name: "A" }).efforts).toEqual({});
  });

  it("rejects an effort for a model its CLI takes none for", () => {
    expect(effortFlagApplies("copilot", "auto")).toBe(false);
    expect(effortFlagApplies("copilot", "claude-haiku-5.5")).toBe(true);
    expect(effortFlagApplies("copilot", null)).toBe(true);
    expect(effortFlagApplies("claude", "auto")).toBe(true);
    const pair = { models: { copilot: "auto" }, efforts: { copilot: "low" } };
    expect(agentUpdateSchema.safeParse(pair).success).toBe(false);
    expect(agentInputSchema.safeParse({ name: "A", ...pair }).success).toBe(false);
    expect(agentUpdateSchema.safeParse({ ...pair, efforts: {} }).success).toBe(true);
  });

  it("checks OpenCode permission rules against OpenCode's grammar", () => {
    const opencode = (rules: string[]) =>
      agentPermissionOverridesSchema.safeParse({ opencode: { allow: rules, deny: rules } });
    expect(
      opencode(["bash(npm test*)", "bash", "webfetch", "read", "task(blackwall-worker)"]).success,
    ).toBe(true);
    for (const rule of ["Bash(npm test:*)", "shell(npm test)", "foo", "bash()", "Task(x)"]) {
      const result = opencode([rule]);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toMatch(
        /bash\(<glob>\) or task\(<agent>\), e\.g\. bash\(npm test\*\)/,
      );
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([
        ["opencode", "allow", 0],
        ["opencode", "deny", 0],
      ]);
    }
  });

  it("leaves Claude and Copilot rules free-form", () => {
    expect(
      agentPermissionOverridesSchema.safeParse({
        claude: { allow: ["Bash(npm test:*)", "anything"] },
        copilot: { deny: ["shell(npm test)", "foo"] },
      }).success,
    ).toBe(true);
  });

  it("runs an agent on the task's CLI unless the task overrides it", () => {
    const parsed = taskSchema.parse(task);
    expect(agentCliFor(parsed, "a1")).toBe("copilot");
    expect(agentCliFor(parsed, "a2")).toBe("claude");
  });
});

describe("reviewOutputSchema", () => {
  const finding = {
    severity: "high",
    tags: ["security"],
    file: "src/a.ts",
    lineStart: 3,
    lineEnd: 4,
    title: "SQL built from input",
    explanation: "User input reaches the query unescaped.",
    suggestedFix: null,
  };

  it("parses a reviewer's findings and rejects unknown fields", () => {
    expect(reviewOutputSchema.parse({ findings: [finding] }).findings).toHaveLength(1);
    expect(reviewOutputSchema.safeParse({ findings: [{ ...finding, id: "x" }] }).success).toBe(
      false,
    );
    expect(
      reviewOutputSchema.safeParse({ findings: [{ ...finding, severity: "blocker" }] }).success,
    ).toBe(false);
  });

  it("exports a JSON Schema for structured output", () => {
    const schema = reviewOutputJsonSchema();
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["findings"]);
  });
});

describe("plan review output", () => {
  it("parses a reviewer's questions and rejects unknown fields", () => {
    const output = { questions: [{ question: "Which locale?", needsHuman: true }] };
    expect(planReviewOutputSchema.parse(output)).toEqual(output);
    expect(planReviewOutputSchema.parse({ questions: [] }).questions).toEqual([]);
    expect(
      planReviewOutputSchema.safeParse({ questions: [{ question: "Why?", needsHuman: "no" }] })
        .success,
    ).toBe(false);
    expect(planReviewOutputSchema.safeParse({ questions: [{ question: " " }] }).success).toBe(
      false,
    );
    expect(planReviewOutputJsonSchema().required).toEqual(["questions"]);
  });

  it("parses the planner's answers, null when the user must decide", () => {
    const output = {
      answers: [
        { question: 1, answer: "Use the existing helper" },
        { question: 2, answer: null },
      ],
      plan: "1. Reuse the helper",
    };
    expect(planAnswersOutputSchema.parse(output)).toEqual(output);
    expect(planAnswersOutputSchema.safeParse({ ...output, plan: "" }).success).toBe(false);
    expect(
      planAnswersOutputSchema.safeParse({ answers: [{ question: 0, answer: "x" }], plan: "p" })
        .success,
    ).toBe(false);
    expect(planAnswersOutputJsonSchema().required).toEqual(["answers", "plan"]);
  });

  it("parses an agent's decisions on open findings", () => {
    const output = {
      decisions: [
        { finding: 1, decision: "fix", reason: "A real defect" },
        { finding: 2, decision: "ignore", reason: "already fixed" },
      ],
    };
    expect(findingDecisionsOutputSchema.parse(output)).toEqual(output);
    const bad = (decision: Record<string, unknown>) =>
      findingDecisionsOutputSchema.safeParse({
        decisions: [{ finding: 1, decision: "fix", reason: "r", ...decision }],
      }).success;
    expect(bad({ finding: 0 })).toBe(false);
    expect(bad({ decision: "skip" })).toBe(false);
    expect(bad({ reason: " " })).toBe(false);
    expect(bad({ extra: true })).toBe(false);
    expect(findingDecisionsOutputJsonSchema().required).toEqual(["decisions"]);
  });
});

describe("delivery", () => {
  it("confirms nothing unless actions are listed, each at most once", () => {
    expect(deliveryConfirmationSchema.parse({})).toEqual({
      actions: [],
      squash: false,
      findingIds: [],
      followUpIndexes: [],
      followUpDestinations: {},
      approve: false,
    });
    expect(deliveryConfirmationSchema.parse({ approve: true }).approve).toBe(true);
    expect(
      deliveryConfirmationSchema.safeParse({ actions: ["push-branch", "push-branch"] }).success,
    ).toBe(false);
    expect(deliveryConfirmationSchema.safeParse({ followUpIndexes: [1, 1] }).success).toBe(false);
    expect(deliveryConfirmationSchema.safeParse({ followUpIndexes: [-1] }).success).toBe(false);
    expect(deliveryConfirmationSchema.safeParse({ actions: ["push-main"] }).success).toBe(false);
    const gate = gateResponseInputSchema.parse({
      gate: "finish",
      decision: "approve",
      delivery: { actions: ["merge-main"], squash: true },
    });
    expect(gate.delivery).toEqual({
      actions: ["merge-main"],
      squash: true,
      findingIds: [],
      followUpIndexes: [],
      followUpDestinations: {},
      approve: false,
    });
  });

  it("parses a create-tasks action", () => {
    const action = {
      kind: "create-tasks",
      items: [
        {
          title: "Add tests",
          description: "Cover login",
          repoId: "r1",
          repoName: "app",
          issueTarget: { owner: "acme", repo: "app", connectionId: "c1" },
          created: { destination: "github-issue", url: "https://github.com/acme/app/issues/4" },
        },
        {
          title: "Docs",
          description: "Write docs",
          repoId: "r1",
          repoName: "app",
          issueTarget: null,
          created: null,
        },
      ],
    };
    expect(deliveryActionSchema.parse(action)).toEqual(action);
  });

  it("parses follow-up destinations by index, defaulting to none", () => {
    expect(deliveryConfirmationSchema.parse({}).followUpDestinations).toEqual({});
    expect(
      deliveryConfirmationSchema.parse({
        followUpIndexes: [0, 2],
        followUpDestinations: { "2": "github-issue", "0": "backlog" },
      }).followUpDestinations,
    ).toEqual({ "2": "github-issue", "0": "backlog" });
    expect(
      deliveryConfirmationSchema.safeParse({ followUpDestinations: { a: "backlog" } }).success,
    ).toBe(false);
    expect(
      deliveryConfirmationSchema.safeParse({ followUpDestinations: { "0": "jira" } }).success,
    ).toBe(false);
  });

  it("parses an issue comment action and a plan approval's issue comment", () => {
    const action = { kind: "issue-comment", url: "https://github.com/a/b/issues/7", body: "Done" };
    expect(deliveryActionSchema.parse(action)).toEqual(action);
    expect(deliveryConfirmationSchema.parse({ actions: ["issue-comment"] }).actions).toEqual([
      "issue-comment",
    ]);
    expect(
      gateResponseInputSchema.parse({
        gate: "plan-approval",
        decision: "approve",
        issueComment: { body: "Plan approved." },
      }).issueComment,
    ).toEqual({ body: "Plan approved." });
    expect(
      gateResponseInputSchema.safeParse({
        gate: "plan-approval",
        decision: "approve",
        issueComment: { body: "" },
      }).success,
    ).toBe(false);
  });

  it("validates the summarizer's output", () => {
    const output = { summary: "Did it", commitMessage: "Do it", shortSummary: "It works" };
    expect(summaryOutputSchema.parse(output)).toEqual(output);
    expect(summaryOutputSchema.safeParse({ summary: "Did it" }).success).toBe(false);
    expect(summaryOutputJsonSchema().required).toEqual([
      "summary",
      "commitMessage",
      "shortSummary",
    ]);
  });

  it("takes optional follow-ups in the summarizer's output", () => {
    const followUps = [{ title: "Add tests", description: "Cover login", repoId: null }];
    const output = {
      summary: "Did it",
      commitMessage: "Do it",
      shortSummary: "It works",
      followUps,
    };
    expect(summaryOutputSchema.parse(output)).toEqual(output);
    expect(summaryOutputSchema.safeParse({ ...output, followUps: "oops" }).success).toBe(false);
    expect(summaryOutputSchema.safeParse({ ...output, extra: 1 }).success).toBe(false);
  });

  it("takes optional memories in the summarizer's output", () => {
    const output = {
      summary: "Did it",
      commitMessage: "Do it",
      shortSummary: "It works",
      memories: [{ kind: "pitfall", text: "Run codegen first", files: ["gen.ts"] }],
    };
    expect(summaryOutputSchema.parse(output)).toEqual(output);
    const without = { summary: "Did it", commitMessage: "Do it", shortSummary: "It works" };
    expect(summaryOutputSchema.parse(without)).toEqual(without);
    expect(summaryOutputSchema.safeParse({ ...output, memories: "oops" }).success).toBe(false);
  });

  it("puts no caps or dependencies on follow-ups in the JSON Schema", () => {
    const json = summaryOutputJsonSchema() as {
      properties: { followUps: { maxItems?: number; items: Record<string, unknown> } };
    };
    const followUps = json.properties.followUps;
    expect(followUps.maxItems).toBeUndefined();
    const text = JSON.stringify(followUps);
    expect(text).not.toMatch(/minLength|maxLength|maxItems|dependsOn/);
    expect(followUps.items).toMatchObject({ required: ["title", "description", "repoId"] });
  });

  it("keeps the summary when the follow-ups are invalid", () => {
    const output = { summary: "Did it", commitMessage: "Do it", followUps: "oops" };
    expect(summaryCoreSchema.parse(output)).toEqual({ summary: "Did it", commitMessage: "Do it" });
  });

  it("parses the short summary apart, so a missing one keeps the summary", () => {
    expect(shortSummarySchema.safeParse({ shortSummary: "  " }).success).toBe(false);
    expect(shortSummarySchema.parse({ shortSummary: " It works " })).toEqual({
      shortSummary: "It works",
    });
    const output = { summary: "Did it", commitMessage: "Do it" };
    expect(summaryCoreSchema.parse(output)).toEqual(output);
  });
});

describe("parseFollowUps", () => {
  const valid = (n: number) => ({ title: `Task ${n}`, description: "Do it", repoId: null });

  it("gives none for anything but an array", () => {
    expect(parseFollowUps(undefined)).toEqual([]);
    expect(parseFollowUps("oops")).toEqual([]);
    expect(parseFollowUps({ title: "x" })).toEqual([]);
  });

  it("drops invalid entries, trims, strips unknown keys and keeps at most the limit", () => {
    const parsed = parseFollowUps([
      { title: "  Add tests  ", description: " Cover login ", repoId: " r2 ", dependsOn: [0] },
      { title: "", description: "No title", repoId: null },
      { title: "No description", description: "  ", repoId: null },
      { title: "x".repeat(121), description: "Too long", repoId: null },
      "oops",
      ...Array.from({ length: MAX_FOLLOW_UPS }, (_, i) => valid(i + 1)),
    ]);
    expect(parsed).toHaveLength(MAX_FOLLOW_UPS);
    expect(parsed[0]).toEqual({ title: "Add tests", description: "Cover login", repoId: "r2" });
    expect(parsed.slice(1).map((f) => f.title)).toEqual(
      Array.from({ length: MAX_FOLLOW_UPS - 1 }, (_, i) => `Task ${i + 1}`),
    );
  });
});

describe("parseFollowUpsReport", () => {
  const valid = (n: number) => ({ title: `Task ${n}`, description: "Do it", repoId: null });

  it("treats a missing or null value as none, and anything else but an array as not a list", () => {
    const none = { followUps: [], notAList: false, dropped: [] };
    expect(parseFollowUpsReport(undefined)).toEqual(none);
    expect(parseFollowUpsReport(null)).toEqual(none);
    expect(parseFollowUpsReport("oops")).toEqual({ followUps: [], notAList: true, dropped: [] });
  });

  it("reports the invalid entries and those over the limit", () => {
    const report = parseFollowUpsReport([
      { title: "  Add tests  ", description: " Cover login ", repoId: " r2 ", dependsOn: [0] },
      { title: "", description: "No title", repoId: null },
      { title: "No description", description: "  ", repoId: null },
      { title: "x".repeat(121), description: "Too long", repoId: null },
      "oops",
      ...Array.from({ length: MAX_FOLLOW_UPS }, (_, i) => valid(i + 1)),
    ]);
    expect(report.notAList).toBe(false);
    expect(report.followUps).toHaveLength(MAX_FOLLOW_UPS);
    expect(report.dropped.map(({ index, title, reason }) => ({ index, title, reason }))).toEqual([
      { index: 1, title: "", reason: "invalid" },
      { index: 2, title: "No description", reason: "invalid" },
      { index: 3, title: "x".repeat(121), reason: "invalid" },
      { index: 4, title: null, reason: "invalid" },
      { index: 4 + MAX_FOLLOW_UPS, title: `Task ${MAX_FOLLOW_UPS}`, reason: "over-limit" },
    ]);
    expect(report.dropped[1]!.detail).toMatch(/^description: /);
    expect(report.dropped[4]!.detail).toBeNull();
  });
});

describe("planListsFollowUps", () => {
  it("is true for a Follow-up tasks heading with a list item", () => {
    expect(planListsFollowUps("## Changes\n\n### Follow-up tasks\n\n- Add tests")).toBe(true);
    expect(planListsFollowUps("## Followup Tasks\n1. Add tests")).toBe(true);
  });

  it("is false without the heading or without a list under it", () => {
    expect(planListsFollowUps(null)).toBe(false);
    expect(planListsFollowUps("## Changes\n\n- Add tests")).toBe(false);
    expect(planListsFollowUps("### Follow-up tasks\n\n## Risks\n\n- None")).toBe(false);
  });
});

describe("parseMemories", () => {
  const valid = (n: number) => ({ kind: "convention", text: `Note ${n}` });

  it("gives none for anything but an array", () => {
    expect(parseMemories(undefined)).toEqual([]);
    expect(parseMemories("oops")).toEqual([]);
    expect(parseMemories({ kind: "convention", text: "x" })).toEqual([]);
  });

  it("drops invalid entries, trims, nulls empty files and keeps at most five", () => {
    const parsed = parseMemories([
      { kind: "pitfall", text: "  Run codegen first  ", files: [], extra: 1 },
      { kind: "rumour", text: "Unknown kind" },
      { kind: "context", text: "   " },
      { kind: "context", text: "x".repeat(501) },
      { kind: "command", text: "pnpm test", files: [""] },
      "oops",
      ...[1, 2, 3, 4, 5].map(valid),
    ]);
    expect(parsed).toHaveLength(MAX_MEMORIES_PER_TASK);
    expect(parsed[0]).toEqual({ kind: "pitfall", text: "Run codegen first", files: null });
    expect(parsed.slice(1).map((m) => m.text)).toEqual(["Note 1", "Note 2", "Note 3", "Note 4"]);
    expect(parseMemories([{ kind: "command", text: "pnpm db", files: ["a.ts"] }])).toEqual([
      { kind: "command", text: "pnpm db", files: ["a.ts"] },
    ]);
    expect(parseMemories([valid(1)])).toEqual([
      { kind: "convention", text: "Note 1", files: null },
    ]);
  });
});

describe("memory backfill schemas", () => {
  it("takes only a memories array and leaves entry checks to parseMemories", () => {
    const reply = memoryBackfillOutputSchema.parse({
      memories: [
        { kind: "convention", text: "Use pnpm" },
        { kind: "rumour", text: "Unknown kind" },
      ],
    });
    expect(parseMemories(reply.memories)).toEqual([
      { kind: "convention", text: "Use pnpm", files: null },
    ]);
    expect(memoryBackfillOutputSchema.safeParse({ memories: [] }).success).toBe(true);
    expect(memoryBackfillOutputSchema.safeParse({ memories: [], summary: "x" }).success).toBe(
      false,
    );
    expect(memoryBackfillOutputSchema.safeParse({}).success).toBe(false);
    expect(memoryBackfillOutputJsonSchema().required).toEqual(["memories"]);
    expect(memoryBackfillOutputJsonSchema().additionalProperties).toBe(false);
  });

  it("checks the status counts", () => {
    const status = { running: true, pending: 3, done: 1, saved: 2, skipped: 0, failed: 0 };
    expect(memoryBackfillStatusSchema.parse(status)).toEqual(status);
    expect(memoryBackfillStatusSchema.safeParse({ ...status, failed: -1 }).success).toBe(false);
    expect(memoryBackfillStatusSchema.safeParse({ ...status, done: 1.5 }).success).toBe(false);
  });
});

describe("memoryUpdateSchema", () => {
  it("accepts a partial patch and null files", () => {
    expect(memoryUpdateSchema.parse({ pinned: true })).toEqual({ pinned: true });
    expect(memoryUpdateSchema.parse({ text: "  Use pnpm ", files: null })).toEqual({
      text: "Use pnpm",
      files: null,
    });
  });

  it("rejects empty or over-long text and an unknown kind", () => {
    expect(memoryUpdateSchema.safeParse({ text: "   " }).success).toBe(false);
    expect(memoryUpdateSchema.safeParse({ text: "x".repeat(MAX_MEMORY_CHARS + 1) }).success).toBe(
      false,
    );
    expect(memoryUpdateSchema.safeParse({ kind: "rumour" }).success).toBe(false);
  });
});

describe("chat schemas", () => {
  it("accepts every action kind in a reply and rejects an overlong title", () => {
    const actions = [
      { kind: "create-task", title: "Add tests", description: "Cover the parser" },
      { kind: "message-task", taskId: "t1", message: "Keep the API stable" },
      { kind: "answer-question", taskId: "t1", questionId: "q1", answer: "Zip" },
      { kind: "stop-task", taskId: "t1" },
      { kind: "resume-task", taskId: "t2" },
      { kind: "resume-task", taskId: "t2", message: "Use the v2 client" },
    ];
    expect(chatReplySchema.parse({ reply: "Done", actions }).actions).toEqual(actions);
    const overlong = { kind: "create-task", title: "x".repeat(121), description: "d" };
    expect(chatReplySchema.safeParse({ reply: "", actions: [overlong] }).success).toBe(false);
    expect(JSON.stringify(chatReplyJsonSchema())).toContain('"anyOf"');
  });

  it("rejects extra keys and blank answers or guidance on actions", () => {
    const parses = (action: unknown) => chatActionProposalSchema.safeParse(action).success;
    const answer = { kind: "answer-question", taskId: "t1", questionId: "q1", answer: "Zip" };
    expect(parses({ ...answer, answer: "  " })).toBe(false);
    expect(parses({ ...answer, questionId: undefined })).toBe(false);
    expect(parses({ ...answer, note: "x" })).toBe(false);
    expect(parses({ kind: "resume-task", taskId: "t1", message: " " })).toBe(false);
    expect(parses({ kind: "resume-task", taskId: "t1", note: "x" })).toBe(false);
  });

  it("takes only the text with a chat message; the URL names the task", () => {
    expect(chatSendInputSchema.parse({ text: " Why? " })).toEqual({ text: "Why?" });
    expect(chatSendInputSchema.parse({ text: "Why?", taskId: "t1" })).toEqual({ text: "Why?" });
  });

  it("requires a chat state's task id, null for the repo's chat", () => {
    const repoChat = {
      repoId: "r1",
      taskId: null,
      explorationId: null,
      busy: false,
      activity: null,
      draft: null,
      messages: [],
    };
    expect(chatStateSchema.parse(repoChat)).toEqual(repoChat);
    expect(chatStateSchema.parse({ ...repoChat, taskId: "t1" }).taskId).toBe("t1");
    expect(chatStateSchema.safeParse({ ...repoChat, taskId: undefined }).success).toBe(false);
    expect(chatStateSchema.parse({ ...repoChat, explorationId: "e1" }).explorationId).toBe("e1");
  });

  it("takes an optional target repo and references on create-task", () => {
    const base = { kind: "create-task", title: "Do it", description: "Why" };
    expect(chatActionProposalSchema.parse({ ...base, repoId: "r2" })).toEqual({
      ...base,
      repoId: "r2",
    });
    expect(
      chatActionProposalSchema.safeParse({ ...base, referenceRepoIds: ["r1", "r3"] }).success,
    ).toBe(true);
    expect(chatActionProposalSchema.safeParse({ ...base, repoId: "" }).success).toBe(false);
  });

  it("takes optional guidance when resuming a task", () => {
    expect(taskResumeInputSchema.parse({})).toEqual({});
    expect(taskResumeInputSchema.parse({ message: " Retry " })).toEqual({ message: "Retry" });
    expect(taskResumeInputSchema.safeParse({ message: "" }).success).toBe(false);
  });

  it("accepts a stored action with its id and applied time", () => {
    const state = {
      repoId: "r1",
      taskId: null,
      explorationId: null,
      busy: false,
      activity: null,
      draft: null,
      messages: [
        {
          id: "m1",
          role: "assistant",
          text: "Ok",
          createdAt: "2026-10-14T10:00:00.000Z",
          actions: [{ kind: "stop-task", taskId: "t1", id: "a1", appliedAt: null }],
        },
      ],
    };
    expect(chatStateSchema.parse(state)).toEqual(state);
    const noId = structuredClone(state);
    delete (noId.messages[0]!.actions[0] as { id?: string }).id;
    expect(chatStateSchema.safeParse(noId).success).toBe(false);
  });

  const githubIssue = {
    kind: "github-issue",
    url: "https://github.com/acme/app/issues/7",
    owner: "acme",
    repo: "app",
    number: 7,
    connectionId: "c1",
    title: "Crash",
  } as const;
  const jiraIssue = {
    kind: "jira-issue",
    key: "SHOP-12",
    connectionId: "c2",
    title: "Checkout",
    url: "https://acme.atlassian.net/browse/SHOP-12",
  } as const;

  it("lets the agent mark a create-task as the attached issue's work, but not send the issue", () => {
    const base = { kind: "create-task", title: "Do it", description: "Why" };
    expect(chatActionProposalSchema.parse({ ...base, fromAttachedIssue: true })).toEqual({
      ...base,
      fromAttachedIssue: true,
    });
    expect(chatActionProposalSchema.safeParse({ ...base, issue: githubIssue }).success).toBe(false);
  });

  it("stores a create-task with its frozen issue", () => {
    const base = { kind: "create-task", title: "Do it", description: "Why", id: "a1" };
    for (const issue of [githubIssue, jiraIssue]) {
      const action = { ...base, appliedAt: null, issue };
      expect(chatActionSchema.parse(action)).toEqual(action);
    }
    // A key neither side knows does not survive.
    expect(chatActionSchema.parse({ ...base, appliedAt: null, bogus: 1 })).not.toHaveProperty(
      "bogus",
    );
    expect(
      chatActionSchema.safeParse({ ...base, appliedAt: null, issue: { kind: "x" } }).success,
    ).toBe(false);
  });

  it("tells whether an attached issue belongs to a repo", () => {
    const repo = (remoteUrl: string | null, jiraProject: string | null = null) => ({
      remoteUrl,
      jiraProject,
    });
    expect(explorationIssueInRepo(githubIssue, repo("https://github.com/Acme/App.git"))).toBe(true);
    expect(explorationIssueInRepo(githubIssue, repo("git@github.com:acme/app.git"))).toBe(true);
    expect(explorationIssueInRepo(githubIssue, repo("https://github.com/acme/other"))).toBe(false);
    expect(explorationIssueInRepo(githubIssue, repo("https://ghe.acme.com/acme/app"))).toBe(false);
    expect(explorationIssueInRepo(githubIssue, repo(null))).toBe(false);
    expect(explorationIssueInRepo(jiraIssue, repo(null, "SHOP"))).toBe(true);
    expect(explorationIssueInRepo(jiraIssue, repo(null, "OPS"))).toBe(false);
    expect(explorationIssueInRepo(jiraIssue, repo("https://github.com/acme/app"))).toBe(false);
  });
});

describe("explorations", () => {
  const exploration = {
    id: "e1",
    title: "Auth flow",
    repoIds: ["r1", "r2"],
    issue: null,
    busy: false,
    unread: true,
    createdAt: "2026-10-14T10:00:00.000Z",
    updatedAt: "2026-10-14T10:00:00.000Z",
  };

  it("parses an exploration and needs at least one repo", () => {
    const parsed = explorationSchema.parse(exploration);
    expect(parsed.repoIds).toEqual(["r1", "r2"]);
    expect(parsed.unread).toBe(true);
    expect(explorationSchema.safeParse({ ...exploration, repoIds: [] }).success).toBe(false);
  });

  it("creates with repos and an optional first message", () => {
    expect(newExplorationInputSchema.parse({ repoIds: ["r1"], message: " Why? " })).toEqual({
      repoIds: ["r1"],
      message: "Why?",
    });
    expect(newExplorationInputSchema.safeParse({ repoIds: [] }).success).toBe(false);
    expect(newExplorationInputSchema.safeParse({ repoIds: ["r1"], message: " " }).success).toBe(
      false,
    );
  });

  it("refuses an empty title or scope in a patch", () => {
    expect(explorationPatchSchema.parse({ title: " Auth " })).toEqual({ title: "Auth" });
    expect(explorationPatchSchema.safeParse({ title: "  " }).success).toBe(false);
    expect(
      explorationPatchSchema.safeParse({ title: "x".repeat(MAX_TITLE_CHARS + 1) }).success,
    ).toBe(false);
    expect(explorationPatchSchema.safeParse({ repoIds: [] }).success).toBe(false);
    expect(explorationPatchSchema.parse({ repoIds: ["r2", "r1"] })).toEqual({
      repoIds: ["r2", "r1"],
    });
  });

  const githubIssue = {
    kind: "github-issue",
    url: "https://github.com/acme/app/issues/12",
    owner: "acme",
    repo: "app",
    number: 12,
    connectionId: null,
    title: "Login fails",
  };
  const jiraIssue = {
    kind: "jira-issue",
    key: "ABC-7",
    connectionId: "c1",
    title: "Speed up search",
    url: "https://acme.atlassian.net/browse/ABC-7",
  };

  it("carries an attached GitHub or Jira issue, or none", () => {
    expect(explorationSchema.parse({ ...exploration, issue: githubIssue }).issue).toEqual(
      githubIssue,
    );
    expect(explorationSchema.parse({ ...exploration, issue: jiraIssue }).issue).toEqual(jiraIssue);
    expect(
      explorationSchema.safeParse({ ...exploration, issue: { ...githubIssue, kind: "github-pr" } })
        .success,
    ).toBe(false);
    expect(explorationSchema.safeParse({ ...exploration, issue: undefined }).success).toBe(false);
  });

  it("attaches and detaches an issue in a patch", () => {
    expect(explorationPatchSchema.parse({ issue: jiraIssue })).toEqual({ issue: jiraIssue });
    expect(explorationPatchSchema.parse({ issue: null })).toEqual({ issue: null });
    expect(explorationPatchSchema.parse({})).toEqual({});
    expect(
      explorationPatchSchema.safeParse({ issue: { ...jiraIssue, kind: "free-text" } }).success,
    ).toBe(false);
    expect(explorationPatchSchema.safeParse({ issue: { ...jiraIssue, url: "x" } }).success).toBe(
      false,
    );
  });
});

describe("issueExcerpt", () => {
  it("collapses whitespace", () => {
    expect(issueExcerpt("  Steps:\n\n1. open\t the app  ")).toBe("Steps: 1. open the app");
    expect(issueExcerpt(null)).toBe("");
  });

  it("cuts long text with an ellipsis", () => {
    const cut = issueExcerpt("word ".repeat(200));
    expect(cut.length).toBeLessThanOrEqual(ISSUE_EXCERPT_CHARS);
    expect(cut.endsWith("…")).toBe(true);
    expect(issueExcerpt("abcdef", 4)).toBe("abc…");
    expect(issueExcerpt("abcd", 4)).toBe("abcd");
  });
});

describe("update-repo-env action", () => {
  const base = { kind: "update-repo-env", repoId: "r1", cli: "claude" };
  const parses = (action: unknown) => chatActionProposalSchema.safeParse(action).success;

  it("accepts set, unset, and both together", () => {
    expect(parses({ ...base, set: [{ name: "FOO", value: "1" }] })).toBe(true);
    expect(parses({ ...base, unset: ["FOO"] })).toBe(true);
    expect(parses({ ...base, set: [{ name: "FOO", value: "1" }], unset: ["BAR"] })).toBe(true);
  });

  it("rejects a change with neither set nor unset, or with both empty", () => {
    expect(parses(base)).toBe(false);
    expect(parses({ ...base, set: [], unset: [] })).toBe(false);
  });

  it("rejects bad variable names in set and unset", () => {
    expect(parses({ ...base, set: [{ name: "1BAD", value: "x" }] })).toBe(false);
    expect(parses({ ...base, unset: ["1BAD"] })).toBe(false);
  });

  it("rejects a value containing a NUL character", () => {
    expect(parses({ ...base, set: [{ name: "FOO", value: "a\0b" }] })).toBe(false);
  });

  it("rejects a name set twice, or set and unset together", () => {
    expect(
      parses({
        ...base,
        set: [
          { name: "FOO", value: "1" },
          { name: "FOO", value: "2" },
        ],
      }),
    ).toBe(false);
    expect(parses({ ...base, set: [{ name: "FOO", value: "1" }], unset: ["FOO"] })).toBe(false);
  });

  it("rejects a missing repoId, an unknown cli, and extra keys", () => {
    expect(parses({ ...base, repoId: undefined, unset: ["FOO"] })).toBe(false);
    expect(parses({ ...base, cli: "vim", unset: ["FOO"] })).toBe(false);
    expect(parses({ ...base, unset: ["FOO"], extra: true })).toBe(false);
    expect(parses({ ...base, set: [{ name: "FOO", value: "1", extra: true }] })).toBe(false);
  });
});

describe("chatReplyJsonSchema", () => {
  function additionalPropertiesValues(node: unknown, found: unknown[] = []): unknown[] {
    if (Array.isArray(node)) {
      for (const item of node) additionalPropertiesValues(item, found);
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "additionalProperties") found.push(value);
        additionalPropertiesValues(value, found);
      }
    }
    return found;
  }

  it("includes the update-repo-env action", () => {
    expect(JSON.stringify(chatReplyJsonSchema())).toContain('"update-repo-env"');
  });

  it("has no propertyNames, which not every CLI's structured output accepts", () => {
    expect(JSON.stringify(chatReplyJsonSchema())).not.toContain("propertyNames");
  });

  it("closes every object with additionalProperties: false", () => {
    const values = additionalPropertiesValues(chatReplyJsonSchema());
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((value) => value === false)).toBe(true);
  });
});

describe("search schemas", () => {
  it("trims the query and defaults the scope to all", () => {
    expect(searchQuerySchema.parse({ q: "  login " })).toEqual({ q: "login", scope: "all" });
    expect(searchQuerySchema.safeParse({ q: "x", scope: "elsewhere" }).success).toBe(false);
  });

  it("parses grouped results", () => {
    const results = {
      tasks: [
        {
          id: "t1",
          title: "Fix login",
          repoId: "r1",
          repoName: "app",
          status: "done",
          archived: true,
          origin: { kind: "free-text" },
          snippet: "…the login form…",
        },
      ],
      backlogItems: [
        {
          id: "b1",
          title: "Login tests",
          repoId: "r1",
          repoName: "app",
          status: "paused",
          origin: { kind: "free-text" },
          snippet: null,
        },
      ],
      repos: [{ id: "r1", name: "app", path: "/code/app" }],
    };
    expect(searchResultsSchema.parse(results)).toEqual(results);
    const promoted = structuredClone(results);
    (promoted.backlogItems[0] as { status: string }).status = "promoted";
    expect(searchResultsSchema.safeParse(promoted).success).toBe(false);
  });
});

describe("stepSchema", () => {
  const step = {
    id: "s1",
    runId: "r1",
    stage: "implement",
    agentId: "a1",
    cli: "copilot",
    trust: "trusted",
    trustForced: false,
    effort: null,
    round: 0,
    visit: 0,
    status: "succeeded",
    sessionId: null,
    error: null,
    createdAt: 0,
    startedAt: null,
    finishedAt: null,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: null,
  };

  it("parses a step with its usage", () => {
    expect(stepSchema.parse(step)).toMatchObject({ inputTokens: 10, costUsd: null });
  });

  it("rejects a negative token count", () => {
    expect(stepSchema.safeParse({ ...step, outputTokens: -1 }).success).toBe(false);
  });

  it("records the effort the step ran at, or null", () => {
    expect(stepSchema.parse(step).effort).toBeNull();
    expect(stepSchema.parse({ ...step, effort: "low" }).effort).toBe("low");
  });
});

describe("repoRenameInputSchema", () => {
  const valid = (name: string) => repoRenameInputSchema.safeParse({ name }).success;

  it("accepts GitHub-style names and trims them", () => {
    expect(repoRenameInputSchema.parse({ name: "  shop-api_v2.web " })).toEqual({
      name: "shop-api_v2.web",
    });
    expect(valid("a".repeat(100))).toBe(true);
  });

  it("rejects names that break on GitHub or on disk", () => {
    for (const name of [
      "",
      "..",
      ".",
      "x.git",
      "shop.",
      "my shop",
      "a/b",
      "CON",
      "lpt1",
      "a".repeat(101),
    ]) {
      expect(valid(name), name).toBe(false);
    }
  });
});

describe("repoRelocateInputSchema", () => {
  it("trims the path", () => {
    expect(repoRelocateInputSchema.parse({ path: "  /a/b  " })).toEqual({ path: "/a/b" });
  });

  it("rejects a blank path", () => {
    for (const path of ["", "   "]) {
      const result = repoRelocateInputSchema.safeParse({ path });
      expect(result.success, JSON.stringify(path)).toBe(false);
      expect(result.error?.issues[0]?.message).toBe("Enter a path");
    }
  });
});
