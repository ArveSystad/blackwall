import { z } from "zod";
import { remoteRepoSlug } from "./remote.js";

/*
 * Domain model shared by core, server and web. Each entity has one zod schema;
 * its TypeScript type is inferred from it. Timestamps are `Date`s in memory and
 * ISO strings on the wire; `z.coerce.date()` accepts both.
 */

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const CONNECTION_KINDS = ["github", "jira"] as const;
export const AGENT_CLIS = ["claude", "copilot", "opencode"] as const;
export const ORIGIN_KINDS = ["jira-issue", "github-pr", "github-issue", "free-text"] as const;
/** How a GitHub PR task treats the PR: work on it, or only review it. */
export const PR_MODES = ["work", "review"] as const;
/** `intervene`: run and let the user intervene. `pause`: pause before each fix round. */
export const TRIAGE_MODES = ["intervene", "pause"] as const;
export const TASK_STATUSES = [
  "queued",
  "running",
  "waiting",
  "needs-you",
  "interrupted",
  "failed",
  "done",
] as const;
/**
 * The `error` of an `interrupted` task the user stopped, which tells a stop
 * apart from a shutdown (no error) or a usage limit (the limit's message).
 */
export const TASK_STOPPED_ERROR = "Stopped by you";
/** The `error` of a task a data import found `running` or `queued` and made `interrupted`. */
export const IMPORT_INTERRUPTED_ERROR = "Interrupted by a data import";
/**
 * `waiting`: eligible to run. `promoted`: turned into a task (`taskId`).
 * `paused`: the user held it back.
 */
export const BACKLOG_STATUSES = ["waiting", "promoted", "paused"] as const;
/** Pipeline stages, in order. */
export const STAGES = [
  "inform",
  "plan-review",
  "implement",
  "checks",
  "code-review",
  "aggregate",
  "summarize",
] as const;
export const STEP_STATUSES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "cancelled",
] as const;
/**
 * What a `needs-you` task waits on. `questions`: grill questions only a human
 * can answer. `plan-approval`: approve the plan before any code is touched.
 * `triage`: triage findings (pause-each-round mode, Medium findings no one
 * has decided on before the summary, or before posting a PR review).
 * `escalation`: the review loop hit its round cap. `finish`: confirm
 * the delivery actions.
 */
export const GATES = ["questions", "plan-approval", "triage", "escalation", "finish"] as const;
/**
 * The user's answer at a gate. `approve` moves on (approve the plan, accept the
 * code as is after an escalation, deliver at finish). `revise` sends the work
 * back (re-plan, or one more fix round), with the message as instructions.
 */
export const GATE_DECISIONS = ["approve", "revise"] as const;
/** Fix rounds in the code review loop before the task escalates to the user. */
export const MAX_FIX_ROUNDS = 3;
/**
 * Grill rounds in Plan review before the plan goes to the user for approval,
 * even if the reviewers still have questions.
 */
export const MAX_GRILL_ROUNDS = 3;
/**
 * Implementer retries per fix round when a check command fails, before the
 * failure becomes a Critical `correctness` finding for the review panel.
 */
export const MAX_CHECK_RETRIES = 1;
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
/** Severities that block the code review loop. */
export const GATING_SEVERITIES = ["critical", "high"] as const satisfies readonly Severity[];
/**
 * Severities that need an explicit fix-or-ignore decision in a work task
 * before it can reach or use its Finish step.
 */
export const TRIAGE_SEVERITIES = [
  "critical",
  "high",
  "medium",
] as const satisfies readonly Severity[];
/**
 * `open`: reported, not yet fixed. `fixed`: a fix round addressed it.
 * `force-fix` / `force-ignore`: the user's override. `merged`: a duplicate the
 * aggregation step folded into another finding (`mergedIntoId`).
 */
export const FINDING_STATUSES = ["open", "fixed", "force-fix", "force-ignore", "merged"] as const;
/** Finding statuses the user can set by hand. */
export const FINDING_OVERRIDES = ["force-fix", "force-ignore"] as const;
export const GRILL_ANSWERERS = ["agent", "user"] as const;
/**
 * Delivery actions offered at finish, in the order they run. Agents never
 * perform these themselves; the harness does, and only the ones the user
 * confirmed. `merge-main` is the free-text finish (rebase onto local main,
 * then fast-forward it); it never leaves the machine and main is never pushed.
 * A free-text task does either `merge-main` or `push-branch` + `open-pr`,
 * never both, and never `merge-main` once its branch was pushed.
 * `issue-comment` comments on a GitHub issue task's issue. `create-tasks`
 * creates the selected follow-up tasks as independent waiting backlog items;
 * local only. It runs last, so follow-ups branch from a main that already has
 * this task's merge.
 */
export const DELIVERY_TARGETS = [
  "push-branch",
  "open-pr",
  "pr-comment",
  "jira-comment",
  "issue-comment",
  "merge-main",
  "pr-review",
  "create-tasks",
] as const;
/** Seed list for the editable finding tags. */
export const DEFAULT_TAGS = [
  "security",
  "correctness",
  "ux",
  "accessibility",
  "design",
  "performance",
  "code-quality",
  "maintainability",
  "architecture",
  "testing",
  "error-handling",
  "concurrency",
  "data",
  "api-contract",
  "dependencies",
  "config",
  "observability",
  "documentation",
  "spelling",
  "i18n",
  "plan-deviation",
  "scope-creep",
] as const;

/**
 * What a repo lets its agents load. `locked`: the harness sandbox only, with no
 * repo or user config. `trusted`: also the repo's own skills, sub-agents and
 * instruction files (project MCP servers and hooks only when turned on, and only
 * for implement steps); read-only steps keep exactly Locked's tool permissions.
 * `unrestricted`: each CLI's full "yolo" mode, with no rules at all.
 */
export const AGENT_TRUST_LEVELS = ["locked", "trusted", "unrestricted"] as const;
/**
 * Whether a GitHub PR task's branch holds only the user's own commits.
 * `unchecked`: not checked yet, or the check failed. `owned`: the PR is the
 * user's, from the base repo, and every commit is theirs. `foreign`: anything
 * else. Only `owned` lets a PR task run above Locked.
 */
export const PR_BRANCH_STATES = ["unchecked", "owned", "foreign"] as const;

export const connectionKindSchema = z.enum(CONNECTION_KINDS);
export const agentCliSchema = z.enum(AGENT_CLIS);
export const originKindSchema = z.enum(ORIGIN_KINDS);
export const prModeSchema = z.enum(PR_MODES);
export const triageModeSchema = z.enum(TRIAGE_MODES);
export const taskStatusSchema = z.enum(TASK_STATUSES);
export const stageSchema = z.enum(STAGES);
export const stepStatusSchema = z.enum(STEP_STATUSES);
export const gateSchema = z.enum(GATES);
export const gateDecisionSchema = z.enum(GATE_DECISIONS);
export const severitySchema = z.enum(SEVERITIES);
export const findingStatusSchema = z.enum(FINDING_STATUSES);
export const findingOverrideSchema = z.enum(FINDING_OVERRIDES);
export const grillAnswererSchema = z.enum(GRILL_ANSWERERS);
export const deliveryTargetSchema = z.enum(DELIVERY_TARGETS);
export const backlogStatusSchema = z.enum(BACKLOG_STATUSES);
export const agentTrustLevelSchema = z.enum(AGENT_TRUST_LEVELS);
export const prBranchSchema = z.enum(PR_BRANCH_STATES);

export type AgentTrustLevel = z.infer<typeof agentTrustLevelSchema>;
export type PrBranch = z.infer<typeof prBranchSchema>;

export type ConnectionKind = z.infer<typeof connectionKindSchema>;
export type AgentCli = z.infer<typeof agentCliSchema>;
export type OriginKind = z.infer<typeof originKindSchema>;
export type PrMode = z.infer<typeof prModeSchema>;
export type TriageMode = z.infer<typeof triageModeSchema>;
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type Stage = z.infer<typeof stageSchema>;
export type StepStatus = z.infer<typeof stepStatusSchema>;
export type Gate = z.infer<typeof gateSchema>;
export type GateDecision = z.infer<typeof gateDecisionSchema>;
export type Severity = z.infer<typeof severitySchema>;
export type FindingStatus = z.infer<typeof findingStatusSchema>;
export type FindingOverride = z.infer<typeof findingOverrideSchema>;
export type GrillAnswerer = z.infer<typeof grillAnswererSchema>;
export type DeliveryTarget = z.infer<typeof deliveryTargetSchema>;
export type BacklogStatus = z.infer<typeof backlogStatusSchema>;

export function isGatingSeverity(severity: Severity): boolean {
  return (GATING_SEVERITIES as readonly Severity[]).includes(severity);
}

/**
 * Whether a finding still needs a fix-or-ignore decision: open and Critical,
 * High or Medium. Applies to every open finding on the task, whatever round
 * reported it; a later review not reporting it again is no decision.
 * Force-fixed, force-ignored, fixed and merged findings count as decided.
 */
export function needsDecision(f: Pick<Finding, "severity" | "status">): boolean {
  return f.status === "open" && (TRIAGE_SEVERITIES as readonly Severity[]).includes(f.severity);
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

const id = z.string().min(1);
const timestamp = z.coerce.date();
const name = z.string().trim().min(1);

/** Longest task or backlog item title. */
export const MAX_TITLE_CHARS = 120;

export const JIRA_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;

/** A Jira project key (`ABC`): the part of an issue key before the dash. */
export const JIRA_PROJECT_PATTERN = /^[A-Z][A-Z0-9_]*$/;

// ---------------------------------------------------------------------------
// CI
// ---------------------------------------------------------------------------

/**
 * Where the watch of a pushed commit's CI stands: `pending` while checks run,
 * `none` when no checks appeared, `timed-out` past the watch's cap and
 * `unavailable` when the token can't read them.
 */
export const CI_STATES = [
  "pending",
  "passed",
  "failed",
  "timed-out",
  "none",
  "unavailable",
] as const;
export const ciStateSchema = z.enum(CI_STATES);
export type CiState = z.infer<typeof ciStateSchema>;

export const CI_CHECK_STATES = ["pending", "passed", "failed", "skipped"] as const;

/** One check on the pushed commit: a check run (GitHub Actions, apps) or a commit status. */
export const ciCheckSchema = z.object({
  name: z.string(),
  kind: z.enum(["check-run", "status"]),
  /** The check run's or status's id; for GitHub Actions the check run id is the job id. */
  id: z.number(),
  state: z.enum(CI_CHECK_STATES),
  /** GitHub's conclusion (check runs) or state (statuses); null while running. */
  conclusion: z.string().nullable(),
  url: z.string().nullable(),
});
export type CiCheck = z.infer<typeof ciCheckSchema>;

/**
 * CI on the commit a task last pushed. Timestamps are ISO strings: the column
 * is JSON, which does not turn them back into Dates.
 */
export const taskCiSchema = z.object({
  state: ciStateSchema,
  sha: z.string(),
  host: z.string(),
  owner: z.string(),
  repo: z.string(),
  checks: z.array(ciCheckSchema),
  /** Why CI can't be read fully (token scope, SSO, no token); null when it can. */
  hint: z.string().nullable(),
  startedAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type TaskCi = z.infer<typeof taskCiSchema>;

/** Hint when the token for `host` lacks the scopes to read check runs or statuses. */
export function ciScopeHint(host: string): string {
  return `The token for ${host} can't read check runs. Give it Checks: read and Commit statuses: read (fine-grained) or \`repo\` (classic) to see CI here.`;
}

/** Hint when the token for `host` is not authorised for the organisation's SAML SSO. */
export function ciSsoHint(host: string): string {
  return `The token for ${host} isn't authorised for SAML SSO. Authorise it under Settings → Tokens → Configure SSO to see CI here.`;
}

/** Hint when blackwall has no token for `host`. */
export function ciMissingTokenHint(host: string): string {
  return `There is no token for ${host}. Add one under Settings → Connections to see CI here.`;
}

// ---------------------------------------------------------------------------
// Follow-ups
// ---------------------------------------------------------------------------

/** Most follow-up tasks kept from one summary. */
export const MAX_FOLLOW_UPS = 20;

/** A follow-up as the summarizer sends it; no length caps, so the CLI never rejects the reply for one. */
export const followUpWireSchema = z.object({
  title: z.string(),
  description: z.string(),
  /** Registered repo id it belongs in; null for the task's own repo. */
  repoId: z.string().nullable(),
});

/** A follow-up task the summarizer proposed, created at finish only if the user confirms it. */
export const followUpSchema = z.object({
  title: name.max(MAX_TITLE_CHARS),
  description: z.string().trim().min(1),
  /** Registered repo id it belongs in; null for the task's own repo. */
  repoId: z.string().trim().min(1).nullable(),
});
export type FollowUp = z.infer<typeof followUpSchema>;

/** A follow-up entry of a summarizer's reply that was not kept, and why. */
export interface DroppedFollowUp {
  /** Its position in the reply's list. */
  index: number;
  /** Its raw title, or null when that is not a string. */
  title: string | null;
  reason: "invalid" | "over-limit";
  /** The validation issues (`path: message`) for an invalid entry; null when over the limit. */
  detail: string | null;
}

/** Payload of the step event Summarize logs when it drops follow-ups. */
export interface FollowUpsDropped {
  /** The reply's follow-ups were present but not a list. */
  notAList: boolean;
  /** How many entries the list had; null when it was not a list. */
  received: number | null;
  kept: number;
  dropped: DroppedFollowUp[];
}

/**
 * The follow-ups of a summarizer's reply and what was dropped from them: a
 * missing or null value gives none, any other non-array is `notAList`,
 * invalid entries are dropped, unknown keys stripped, and at most
 * {@link MAX_FOLLOW_UPS} kept.
 */
export function parseFollowUpsReport(raw: unknown): {
  followUps: FollowUp[];
  notAList: boolean;
  dropped: DroppedFollowUp[];
} {
  if (raw === undefined || raw === null) return { followUps: [], notAList: false, dropped: [] };
  if (!Array.isArray(raw)) return { followUps: [], notAList: true, dropped: [] };
  const followUps: FollowUp[] = [];
  const dropped: DroppedFollowUp[] = [];
  raw.forEach((entry: unknown, index) => {
    const rawTitle =
      typeof entry === "object" && entry !== null
        ? (entry as { title?: unknown }).title
        : undefined;
    const title = typeof rawTitle === "string" ? rawTitle : null;
    const parsed = followUpSchema.safeParse(entry);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(entry)"}: ${issue.message}`)
        .join("; ");
      dropped.push({ index, title, reason: "invalid", detail });
    } else if (followUps.length >= MAX_FOLLOW_UPS) {
      dropped.push({ index, title, reason: "over-limit", detail: null });
    } else {
      followUps.push(parsed.data);
    }
  });
  return { followUps, notAList: false, dropped };
}

/** The valid follow-ups of a summarizer's reply (see {@link parseFollowUpsReport}). */
export function parseFollowUps(raw: unknown): FollowUp[] {
  return parseFollowUpsReport(raw).followUps;
}

/**
 * Whether a plan lists follow-up tasks: a level 2–4 "Follow-up tasks"
 * heading with at least one list item before the next heading.
 */
export function planListsFollowUps(plan: string | null): boolean {
  if (!plan) return false;
  const lines = plan.split(/\r?\n/);
  let inSection = false;
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) {
      inSection = /^#{2,4}\s+follow-?up tasks\s*#*\s*$/i.test(line);
      continue;
    }
    if (inSection && /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Subtasks
// ---------------------------------------------------------------------------

/** Most subtasks one plan may split into. */
export const MAX_SUBTASKS = 10;

/**
 * One repo's part of a plan split across repos: started as its own task in
 * that repo when the user approves the plan.
 */
export const subtaskSchema = z.object({
  /** Registered repo id: the task's own repo or one of its reference repos. */
  repoId: z.string().trim().min(1),
  title: name.max(MAX_TITLE_CHARS),
  /** That repo's part of the plan, with the contracts the parts share; the subtask's details. */
  description: z.string().trim().min(1),
});
export type Subtask = z.infer<typeof subtaskSchema>;

/** A subtask as the planner sends it; no length caps, so the CLI never rejects the reply for one. */
export const subtaskWireSchema = z.object({
  repoId: z.string(),
  title: z.string(),
  description: z.string(),
});

/** The planner's answer when it turns a plan's `### Subtasks` section into data. */
export const subtasksOutputSchema = z.object({ subtasks: z.array(subtaskWireSchema) }).strict();
export type SubtasksOutput = z.infer<typeof subtasksOutputSchema>;

/** JSON Schema of the planner's subtasks answer. */
export function subtasksOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(subtasksOutputSchema);
}

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

/**
 * What a memory is about: a convention to follow, a pitfall to avoid, a
 * decision the user made, a command to run, or background context.
 */
export const MEMORY_KINDS = ["convention", "pitfall", "decision", "command", "context"] as const;
export const memoryKindSchema = z.enum(MEMORY_KINDS);
export type MemoryKind = z.infer<typeof memoryKindSchema>;

/** Longest memory text. */
export const MAX_MEMORY_CHARS = 500;

/** Most memories kept from one summary. */
export const MAX_MEMORIES_PER_TASK = 5;

/**
 * A lasting fact about a repo, saved by the summarizer and shown to later
 * tasks and chats in that repo. Notes from reviews of someone else's pull
 * request are held (`awaitingMerge`) until it merges into the repo's default
 * branch.
 */
export const memorySchema = z.object({
  id,
  repoId: id,
  /** The task that saved it; null once that task is deleted. */
  sourceTaskId: id.nullable(),
  kind: memoryKindSchema,
  text: z.string().trim().min(1).max(MAX_MEMORY_CHARS),
  /** Repo-relative paths it is about; null when none. */
  files: z.array(z.string().min(1)).nullable(),
  /** Always included in prompts, ahead of the search matches. */
  pinned: z.boolean(),
  /** Held until the reviewed pull request merges into the repo's default branch. */
  awaitingMerge: z.boolean(),
  /** When the user last edited it; null if never. Edited notes are never replaced. */
  editedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Memory = z.infer<typeof memorySchema>;

/** A memory to save. */
export const memoryInputSchema = z.object({
  kind: memoryKindSchema,
  text: z.string().trim().min(1).max(MAX_MEMORY_CHARS),
  files: z.array(z.string().trim().min(1)).nullable().optional(),
});
export type MemoryInput = z.infer<typeof memoryInputSchema>;

/** A `PATCH /api/repos/:repoId/memories/:id` body; any change marks the note edited. */
export const memoryUpdateSchema = z.object({
  kind: memoryKindSchema.optional(),
  text: memorySchema.shape.text.optional(),
  files: z.array(z.string().trim().min(1)).nullable().optional(),
  pinned: z.boolean().optional(),
});
export type MemoryUpdate = z.infer<typeof memoryUpdateSchema>;

/** A repo's notes: the active ones (pinned first, then newest) and the held ones (newest first). */
export const repoMemoriesSchema = z.object({
  memories: memorySchema.array(),
  awaitingMerge: memorySchema.array(),
});
export type RepoMemories = z.infer<typeof repoMemoriesSchema>;

/** A memory as the summarizer sends it; no caps, so the CLI never rejects the reply for one. */
export const memoryWireSchema = z.object({
  kind: z.string(),
  text: z.string(),
  files: z.array(z.string()).nullable().optional(),
});

/**
 * The valid memories of a summarizer's reply: anything but an array gives
 * none, invalid entries are dropped, empty `files` become null, and at most
 * {@link MAX_MEMORIES_PER_TASK} kept.
 */
export function parseMemories(raw: unknown): MemoryInput[] {
  if (!Array.isArray(raw)) return [];
  const valid: MemoryInput[] = [];
  for (const entry of raw) {
    const parsed = memoryInputSchema.safeParse(entry);
    if (!parsed.success) continue;
    const files = parsed.data.files?.length ? parsed.data.files : null;
    valid.push({ ...parsed.data, files });
  }
  return valid.slice(0, MAX_MEMORIES_PER_TASK);
}

// ---------------------------------------------------------------------------
// Connections, repos, agents, tags, settings
// ---------------------------------------------------------------------------

/** A GitHub.com/GHE host or Jira Cloud site. The token lives in the OS keychain, never here. */
export const connectionSchema = z.object({
  id,
  name,
  kind: connectionKindSchema,
  baseUrl: z.url(),
  /** Non-secret auth metadata, e.g. the Jira account email. */
  authMeta: z.record(z.string(), z.string()),
  /** Whether a token is stored in the keychain. */
  tokenSet: z.boolean(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Connection = z.infer<typeof connectionSchema>;

/**
 * A connection as the API returns it. Carries only whether a token is available
 * (keychain or env override), never the token itself.
 */
export const connectionViewSchema = connectionSchema
  .omit({ tokenSet: true })
  .extend({ hasToken: z.boolean() })
  .strict();
export type ConnectionView = z.infer<typeof connectionViewSchema>;

/** `authMeta` key holding the Jira Cloud account email (Basic auth is email + API token). */
export const JIRA_EMAIL_META = "email";

const secret = z.string().trim().min(1);

type ConnectionAuth = { kind: ConnectionKind; authMeta: Record<string, string> };

/** Why a connection's auth metadata is incomplete (Jira needs the account email), if it is. */
export function connectionAuthProblem({ kind, authMeta }: ConnectionAuth): string | undefined {
  if (kind === "jira" && !z.email().safeParse(authMeta[JIRA_EMAIL_META]).success) {
    return "Jira connections need the account email";
  }
  return undefined;
}

function checkConnectionAuth(value: ConnectionAuth, ctx: z.RefinementCtx): void {
  const message = connectionAuthProblem(value);
  if (message) ctx.addIssue({ code: "custom", path: ["authMeta", JIRA_EMAIL_META], message });
}

/** Body for creating a connection; `token`, when given, goes straight to the keychain. */
export const connectionInputSchema = connectionSchema
  .pick({ name: true, kind: true, baseUrl: true })
  .extend({ authMeta: connectionSchema.shape.authMeta.default({}), token: secret.optional() })
  .superRefine(checkConnectionAuth);
export type ConnectionInput = z.input<typeof connectionInputSchema>;

/** Body for editing a connection. The kind is fixed once created. */
export const connectionUpdateSchema = z.object({
  name: connectionSchema.shape.name.optional(),
  baseUrl: connectionSchema.shape.baseUrl.optional(),
  authMeta: connectionSchema.shape.authMeta.optional(),
});
export type ConnectionUpdate = z.infer<typeof connectionUpdateSchema>;

/** Body for storing a connection's token in the keychain. */
export const tokenInputSchema = z.object({ token: secret });
export type TokenInput = z.infer<typeof tokenInputSchema>;

/** Outcome of "Test connection" (GitHub `GET /user`, Jira `GET /rest/api/3/myself`). */
export const connectionTestResultSchema = z.discriminatedUnion("ok", [
  /** `account` is the GitHub login or the Jira display name. */
  z.object({ ok: z.literal(true), account: z.string() }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);
export type ConnectionTestResult = z.infer<typeof connectionTestResultSchema>;

/** Finds the connection for a git remote (GitHub/GHE) or a Jira URL. */
export const resolveConnectionInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("github"), remote: z.string().trim().min(1) }),
  z.object({ kind: z.literal("jira"), url: z.url() }),
]);
export type ResolveConnectionInput = z.infer<typeof resolveConnectionInputSchema>;

/** How many backlog tasks may run at once in one repo. */
export const backlogCapSchema = z.int().min(1).max(20);

/** A repo's default branch when none is configured. */
export const DEFAULT_BRANCH = "main";

/**
 * A local branch name, roughly as `git check-ref-format --branch` allows. Refuses
 * anything git would read as an option (a leading `-`) or a full ref (`refs/…`).
 */
export const branchNameSchema = z
  .string()
  .trim()
  .min(1, "Branch name can't be empty")
  .max(255)
  .refine(
    (b) =>
      !/[\s~^:?*[\\]/.test(b) &&
      !b.includes("..") &&
      !b.includes("@{") &&
      !/^[-/]/.test(b) &&
      !/(\/|\.lock|\.)$/.test(b) &&
      !b.includes("//") &&
      !b.startsWith("refs/"),
    "Not a valid branch name",
  );

/** An environment variable name, as the agent-CLI environment accepts it. */
export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Environment variables for one CLI, by name. Values are kept exactly as
 * typed (empty allowed); only a NUL byte is refused, which no process
 * environment can carry.
 */
const envNameSchema = z.string().regex(ENV_NAME_PATTERN, "Expected a variable name like MY_VAR");
const envValueSchema = z
  .string()
  .refine((v) => !v.includes("\0"), "Values can't contain a NUL character");

export const cliEnvVarsSchema = z.record(envNameSchema, envValueSchema);
export type CliEnvVars = z.infer<typeof cliEnvVarsSchema>;

/** Environment variables per agent CLI; a missing CLI sets none. */
export const cliEnvSchema = z.partialRecord(agentCliSchema, cliEnvVarsSchema);
export type CliEnv = z.infer<typeof cliEnvSchema>;

/** One environment variable as a name and value, for shapes that avoid records. */
export const cliEnvVarSchema = z.object({ name: envNameSchema, value: envValueSchema }).strict();
export type CliEnvVar = z.infer<typeof cliEnvVarSchema>;

/**
 * The fields of a change to one CLI's variables: `set` adds or overwrites,
 * `unset` removes. Arrays rather than records, so the chat's structured
 * output schema stays within what every CLI accepts.
 */
const repoCliEnvChangeFields = {
  cli: agentCliSchema,
  set: z.array(cliEnvVarSchema).optional(),
  unset: z.array(envNameSchema).optional(),
};

/** Refuses an empty change, a name listed twice, and a name both set and unset. */
function refineCliEnvChange(
  change: { set?: readonly CliEnvVar[] | undefined; unset?: readonly string[] | undefined },
  ctx: z.RefinementCtx,
): void {
  const set = change.set ?? [];
  const unset = change.unset ?? [];
  if (set.length === 0 && unset.length === 0) {
    ctx.addIssue({ code: "custom", message: "Set or unset at least one variable" });
    return;
  }
  const setNames = new Set<string>();
  for (const { name } of set) {
    if (setNames.has(name)) {
      ctx.addIssue({ code: "custom", path: ["set"], message: `${name} is set twice` });
    }
    setNames.add(name);
  }
  const unsetNames = new Set<string>();
  for (const name of unset) {
    if (unsetNames.has(name)) {
      ctx.addIssue({ code: "custom", path: ["unset"], message: `${name} is unset twice` });
    } else if (setNames.has(name)) {
      ctx.addIssue({
        code: "custom",
        path: ["unset"],
        message: `${name} is both set and unset`,
      });
    }
    unsetNames.add(name);
  }
}

/** Body for changing some of a repo's variables for one CLI; other names stay as they are. */
export const repoCliEnvChangeSchema = z
  .object(repoCliEnvChangeFields)
  .strict()
  .superRefine(refineCliEnvChange);
export type RepoCliEnvChange = z.infer<typeof repoCliEnvChangeSchema>;

export const repoSchema = z.object({
  id,
  /** Absolute path of the local git repo. */
  path: z.string().min(1),
  name,
  remoteUrl: z.string().nullable(),
  /** The remote as `host/path` (see `remoteKey`); matches the repo across machines on import. */
  remoteKey: z.string().nullable(),
  connectionId: id.nullable(),
  /** Build/test commands run in the Checks stage; empty = skip. */
  checkCommands: z.array(z.string().trim().min(1)),
  /** Commands run in each task worktree before agents work (dependency install); empty = no setup. */
  setupCommands: z.array(z.string().trim().min(1)),
  /** Commands Run project starts side by side in the repo's folder; empty = disabled. */
  runCommands: z.array(z.string().trim().min(1)),
  /** CLI new tasks in this repo run their agents on. */
  defaultCli: agentCliSchema,
  /**
   * Environment variables set for this repo's agents, per CLI (e.g.
   * `CLAUDE_CONFIG_DIR` to use another account). Blackwall's own variables
   * still win. Stored in plain text.
   */
  cliEnv: cliEnvSchema,
  /** Origin the new-task and backlog forms open on for this repo. */
  defaultOrigin: originKindSchema,
  /** Backlog tasks running at once in this repo; null uses the global setting. */
  maxBacklogTasks: backlogCapSchema.nullable(),
  /** Branch new tasks fork from, free-text tasks merge into, PRs target and the Backlog pushes. */
  defaultBranch: branchNameSchema,
  /** Listed first, with a star. */
  favorite: z.boolean(),
  /** Manual order among repos in the same favourite group. */
  position: z.int(),
  /** Watch CI after a task pushes its branch; matters only for GitHub/GHE remotes. */
  watchCi: z.boolean(),
  /** Whether the New task form starts with "Work in the repo folder" ticked; never applied by the server. */
  defaultInRepo: z.boolean(),
  /** Jira project key whose open issues the Backlog lists; null = none. */
  jiraProject: z
    .string()
    .regex(JIRA_PROJECT_PATTERN, "Expected a Jira project key like ABC")
    .nullable(),
  /**
   * Other registered repos whose files the read-only agents (planner, reviewers,
   * summarizer) and the chat may read. Implementers stay in the worktree.
   */
  referenceRepoIds: z.array(id),
  /** What the repo's agents may load and do; see {@link AGENT_TRUST_LEVELS}. */
  agentTrust: agentTrustLevelSchema,
  /** Trusted only: implement steps also start the repo's project MCP servers. */
  trustProjectMcp: z.boolean(),
  /** Trusted only: implement steps also run the repo's project hooks (OpenCode: plugins). */
  trustProjectHooks: z.boolean(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Repo = z.infer<typeof repoSchema>;

/**
 * A registry repo as the API returns it, with whether its folder still exists
 * and, after a rename stopped partway, the name a retry should finish it with.
 */
export const repoViewSchema = repoSchema.extend({
  exists: z.boolean(),
  renamePending: z.string().nullable().default(null),
});
export type RepoView = z.infer<typeof repoViewSchema>;

/** The repo's local default branch vs `origin/<branch>`, as of the last fetch. */
export const repoSyncSchema = z.object({
  branch: z.string().min(1),
  /** Local commits `origin/<branch>` doesn't have. */
  ahead: z.int().min(0),
  /** `origin/<branch>` commits the local branch doesn't have. */
  behind: z.int().min(0),
});
export type RepoSync = z.infer<typeof repoSyncSchema>;

/** Files above this size are listed in the Code view but not shown. */
export const MAX_CODE_FILE_BYTES = 1024 * 1024;

/** Repo images above this size are not served to the Code view's rendered Markdown. */
export const MAX_CODE_IMAGE_BYTES = 10 * 1024 * 1024;

/** How a file in the repo's working copy differs from HEAD; `null` when unchanged. */
export const repoFileChangeSchema = z
  .enum(["modified", "added", "deleted", "renamed", "untracked"])
  .nullable();
export type RepoFileChange = z.infer<typeof repoFileChangeSchema>;

/** The repo's working copy as the Code view lists it: tracked and untracked, not ignored, files. */
export const repoTreeSchema = z.object({
  /** The checked-out branch; `HEAD` when detached. */
  branch: z.string().min(1),
  files: z.array(z.object({ path: z.string().min(1), change: repoFileChangeSchema })),
  /** The in-repo task holding the repo's folder, whose branch a commit would land on. */
  activeInRepoTask: z.object({ id: z.string(), title: z.string() }).nullable(),
});
export type RepoTree = z.infer<typeof repoTreeSchema>;
export type RepoTreeFile = RepoTree["files"][number];

/** One working-copy file for the Code view, with its whole-file diff against HEAD when changed. */
export const repoFileSchema = z.object({
  path: z.string().min(1),
  change: repoFileChangeSchema,
  kind: z.enum(["text", "binary", "too-large", "symlink", "deleted"]),
  size: z.int().min(0),
  /** The file's text; `null` unless `kind` is `text`. */
  content: z.string().nullable(),
  /** `git diff HEAD` of the file with every line as context; `null` when unchanged or untracked. */
  diff: z.string().nullable(),
});
export type RepoFile = z.infer<typeof repoFileSchema>;

/** Body for committing every change in the repo's own folder. */
export const repoCommitInputSchema = z.object({
  message: z.string().trim().min(1),
  /** The branch the user saw; the commit is refused when the checkout is now on another. */
  branch: z.string().min(1),
});
export type RepoCommitInput = z.infer<typeof repoCommitInputSchema>;

export const repoCommitResultSchema = z.object({ sha: z.string(), branch: z.string() });
export type RepoCommitResult = z.infer<typeof repoCommitResultSchema>;

/** Body for registering one repo. */
export const repoInputSchema = z.object({
  path: z.string().trim().min(1),
  /** Defaults to the folder name. */
  name: name.optional(),
  /** Omitted: suggested from the repo's build files. Empty: Checks are skipped. */
  checkCommands: repoSchema.shape.checkCommands.optional(),
  /** Omitted: suggested from the repo's lockfiles. Empty: no setup. */
  setupCommands: repoSchema.shape.setupCommands.optional(),
  /** Omitted: none. */
  cliEnv: cliEnvSchema.optional(),
});
export type RepoInput = z.input<typeof repoInputSchema>;

/** A list of reference repo ids, as the user picks them. */
const referenceRepoIdsSchema = z
  .array(id)
  .refine((ids) => new Set(ids).size === ids.length, "Each repo can be listed only once");

/** Body for editing a repo. The path is fixed once registered. */
export const repoUpdateSchema = z.object({
  name: name.optional(),
  checkCommands: repoSchema.shape.checkCommands.optional(),
  setupCommands: repoSchema.shape.setupCommands.optional(),
  runCommands: repoSchema.shape.runCommands.optional(),
  defaultCli: agentCliSchema.optional(),
  /** Replaces the whole record. */
  cliEnv: cliEnvSchema.optional(),
  defaultOrigin: originKindSchema.optional(),
  maxBacklogTasks: backlogCapSchema.nullable().optional(),
  defaultBranch: branchNameSchema.optional(),
  favorite: z.boolean().optional(),
  watchCi: z.boolean().optional(),
  defaultInRepo: z.boolean().optional(),
  jiraProject: z
    .string()
    .trim()
    .regex(JIRA_PROJECT_PATTERN, "Expected a Jira project key like ABC")
    .nullable()
    .optional(),
  referenceRepoIds: referenceRepoIdsSchema.optional(),
  agentTrust: agentTrustLevelSchema.optional(),
  trustProjectMcp: z.boolean().optional(),
  trustProjectHooks: z.boolean().optional(),
});
export type RepoUpdate = z.infer<typeof repoUpdateSchema>;

/** Run project output kept per repo: the tail, like a terminal's scrollback. */
export const MAX_PROJECT_OUTPUT_CHARS = 200_000;

/**
 * Where a repo's Run project run is: `starting` until its commands have stayed
 * up for the grace period, then `running`; `stopping` while the user's stop
 * kills them; `stopped` after that, `exited` when every command exited 0 and
 * `failed` when one could not start or exited non-zero.
 */
export const PROJECT_RUN_STATUSES = [
  "starting",
  "running",
  "stopping",
  "stopped",
  "exited",
  "failed",
] as const;
export const projectRunStatusSchema = z.enum(PROJECT_RUN_STATUSES);
export type ProjectRunStatus = z.infer<typeof projectRunStatusSchema>;

/** A repo's latest Run project run; one per repo, kept in the server's memory. */
export const projectRunSchema = z.object({
  repoId: id,
  /** Tells a new run from the previous one of the same repo. */
  runId: z.string().min(1),
  status: projectRunStatusSchema,
  /** The repo's run commands as they were when the run started. */
  commands: z.array(z.string()),
  startedAt: timestamp,
  endedAt: timestamp.nullable(),
  /** Why the run failed, in status `failed`. */
  error: z.string().nullable(),
});
export type ProjectRun = z.infer<typeof projectRunSchema>;

/** `GET /api/repos/:id/run/output`: the tail of a run's output. */
export const projectRunOutputSchema = z.object({
  runId: z.string().min(1),
  /** Characters written since the run started; `text` is the last of them. */
  end: z.int().min(0),
  text: z.string(),
});
export type ProjectRunOutput = z.infer<typeof projectRunOutputSchema>;

/** The steps of a repo rename, in the order they run. */
export const REPO_RENAME_STEPS = ["github", "origin", "folder", "records"] as const;
export const repoRenameStepSchema = z.enum(REPO_RENAME_STEPS);
export type RepoRenameStep = z.infer<typeof repoRenameStepSchema>;

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * `POST /api/repos/:id/rename` body: a name valid both as a GitHub repo name
 * and as a folder name on every OS.
 */
export const repoRenameInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a name")
    .max(100, "Use at most 100 characters")
    .regex(/^[A-Za-z0-9._-]+$/, "Use only letters, digits, '.', '-' and '_'")
    .refine((value) => value !== "." && value !== "..", "Not a valid repo name")
    .refine((value) => !value.endsWith("."), "Can't end with '.'")
    .refine((value) => !/\.git$/i.test(value), "Can't end with .git")
    .refine((value) => !WINDOWS_RESERVED_NAME.test(value), "That name is reserved on Windows"),
});
export type RepoRenameInput = z.infer<typeof repoRenameInputSchema>;

/**
 * What a rename did. Steps that ran are `completed`; steps that were already
 * done (from an earlier, partial run) are `skipped`. `failed` names the step
 * that stopped it; the steps after it did not run and nothing was rolled back.
 */
export const repoRenameResultSchema = z.object({
  repo: repoSchema,
  completed: z.array(repoRenameStepSchema),
  skipped: z.array(repoRenameStepSchema),
  failed: z.object({ step: repoRenameStepSchema, message: z.string() }).nullable(),
});
export type RepoRenameResult = z.infer<typeof repoRenameResultSchema>;

/**
 * `POST /api/repos/:id/relocate` body: the folder the user moved or renamed
 * the repo to on disk.
 */
export const repoRelocateInputSchema = z.object({
  path: z.string().trim().min(1, "Enter a path"),
});
export type RepoRelocateInput = z.infer<typeof repoRelocateInputSchema>;

/** What a relocate returns: the repo at its new path. */
export const repoRelocateResultSchema = z.object({ repo: repoSchema });
export type RepoRelocateResult = z.infer<typeof repoRelocateResultSchema>;

/** `POST /api/repos/reorder` body: every repo id in the new order. */
export const reorderReposInputSchema = z.object({
  ids: z
    .array(id)
    .refine((ids) => new Set(ids).size === ids.length, "Each repo can be listed only once"),
});
export type ReorderReposInput = z.infer<typeof reorderReposInputSchema>;

export const DEFAULT_REPO_SCAN_DEPTH = 3;

/** Body for registering every git repo under a root folder. */
export const repoScanInputSchema = z.object({
  root: z.string().trim().min(1),
  /** How many folder levels below `root` to look; 0 checks only `root` itself. */
  maxDepth: z.int().min(0).max(8).default(DEFAULT_REPO_SCAN_DEPTH),
});
export type RepoScanInput = z.input<typeof repoScanInputSchema>;

export const repoScanResultSchema = z.object({
  /** Newly registered repos. */
  added: z.array(repoSchema),
  /** Paths of git repos found that were already registered. */
  skipped: z.array(z.string()),
});
export type RepoScanResult = z.infer<typeof repoScanResultSchema>;

/**
 * Extra permission rules for one agent, in its CLI's own syntax (Claude:
 * `Bash(npm test:*)`, Copilot: `shell(npm test)`, OpenCode: `bash(npm test*)`).
 * Added on top of the stage's permission profile; deny rules always win, so an
 * allow cannot undo a built-in deny.
 */
export const permissionOverridesSchema = z.object({
  allow: z.array(z.string().trim().min(1)).optional(),
  deny: z.array(z.string().trim().min(1)).optional(),
});
export type PermissionOverrides = z.infer<typeof permissionOverridesSchema>;

/** Model id per CLI; a CLI without an entry runs the agent on its own default model. */
export const agentModelsSchema = z.partialRecord(agentCliSchema, z.string().trim().min(1));
export type AgentModels = z.infer<typeof agentModelsSchema>;

/**
 * Reasoning effort levels each CLI accepts, in its own flag's syntax; an empty
 * list means the CLI has no effort setting. Copilot also lists `none` and
 * `minimal`, but Claude models on Copilot reject them, so they are left out.
 */
export const AGENT_EFFORT_LEVELS: Record<AgentCli, readonly string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  copilot: ["low", "medium", "high", "xhigh", "max"],
  opencode: [],
};

/**
 * Model ids a CLI refuses an effort for: it exits instead of ignoring the
 * flag. Copilot's `auto` router takes no reasoning effort.
 */
export const AGENT_EFFORT_UNSUPPORTED_MODELS: Partial<Record<AgentCli, RegExp>> = {
  copilot: /^auto$/i,
};

/**
 * Whether an effort may be passed to `cli` for `model` (null for the CLI's
 * default model). False for models in {@link AGENT_EFFORT_UNSUPPORTED_MODELS}.
 */
export function effortFlagApplies(cli: AgentCli, model: string | null | undefined): boolean {
  const unsupported = AGENT_EFFORT_UNSUPPORTED_MODELS[cli];
  return !(model && unsupported?.test(model.trim()));
}

/** Reasoning effort per CLI; a CLI without an entry runs at its own default effort. */
export const agentEffortsSchema = z
  .partialRecord(agentCliSchema, z.string().trim().min(1))
  .superRefine((efforts, ctx) => {
    for (const cli of AGENT_CLIS) {
      const effort = efforts[cli];
      if (effort === undefined) continue;
      const levels = AGENT_EFFORT_LEVELS[cli];
      if (levels.includes(effort)) continue;
      ctx.addIssue({
        code: "custom",
        path: [cli],
        message:
          levels.length === 0
            ? `${cli} has no effort setting`
            : `Invalid ${cli} effort "${effort}". Allowed: ${levels.join(", ")}`,
      });
    }
  });
export type AgentEfforts = z.infer<typeof agentEffortsSchema>;

/** Rejects an effort paired with a model its CLI refuses an effort for. */
function refineModelEfforts(
  agent: { models?: AgentModels | undefined; efforts?: AgentEfforts | undefined },
  ctx: z.RefinementCtx,
): void {
  for (const cli of AGENT_CLIS) {
    const model = agent.models?.[cli];
    if (agent.efforts?.[cli] === undefined || effortFlagApplies(cli, model)) continue;
    ctx.addIssue({
      code: "custom",
      path: ["efforts", cli],
      message: `${cli} model "${model}" takes no effort; leave the effort blank`,
    });
  }
}

/** OpenCode permission keys a rule may name; `bash` also takes a command glob. */
export const OPENCODE_TOOLS = [
  "read",
  "grep",
  "glob",
  "list",
  "edit",
  "todowrite",
  "todoread",
  "webfetch",
  "websearch",
  "codesearch",
  "task",
  "skill",
  "lsp",
  "external_directory",
  "bash",
] as const;

/**
 * One OpenCode permission rule: a tool key from {@link OPENCODE_TOOLS},
 * `bash(<glob>)` for matching shell commands, or `task(<glob>)` for matching
 * sub-agent names. OpenCode rules become config, not flags, so unlike Claude's
 * and Copilot's they are checked here.
 */
export const opencodeRuleSchema = z.union([
  z.enum(OPENCODE_TOOLS),
  z.string().regex(/^bash\(.+\)$/),
  z.string().regex(/^task\(.+\)$/),
]);

const OPENCODE_RULE_HELP = `OpenCode rules are a tool name (${OPENCODE_TOOLS.join(", ")}) bash(<glob>) or task(<agent>), e.g. bash(npm test*) or task(blackwall-worker)`;

/** Permission overrides per CLI, since each CLI has its own rule syntax. */
export const agentPermissionOverridesSchema = z
  .partialRecord(agentCliSchema, permissionOverridesSchema)
  .superRefine((overrides, ctx) => {
    for (const kind of ["allow", "deny"] as const) {
      overrides.opencode?.[kind]?.forEach((rule, index) => {
        if (!opencodeRuleSchema.safeParse(rule).success) {
          ctx.addIssue({
            code: "custom",
            path: ["opencode", kind, index],
            message: `Invalid OpenCode rule "${rule}". ${OPENCODE_RULE_HELP}`,
          });
        }
      });
    }
  });
export type AgentPermissionOverrides = z.infer<typeof agentPermissionOverridesSchema>;

/**
 * Agent library entry. Agents are not tied to a CLI: a task runs them on its
 * repo's default CLI, or on the CLI chosen for that agent on the task.
 */
export const agentSchema = z.object({
  id,
  name,
  models: agentModelsSchema,
  efforts: agentEffortsSchema,
  /** Role prompt / persona. */
  prompt: z.string(),
  eligibleStages: z.array(stageSchema),
  permissionOverrides: agentPermissionOverridesSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Agent = z.infer<typeof agentSchema>;

export const agentInputSchema = agentSchema
  .pick({ name: true })
  .extend({
    models: agentModelsSchema.default({}),
    efforts: agentEffortsSchema.default({}),
    prompt: agentSchema.shape.prompt.default(""),
    eligibleStages: agentSchema.shape.eligibleStages.default([]),
    permissionOverrides: agentPermissionOverridesSchema.default({}),
  })
  .superRefine(refineModelEfforts);
export type AgentInput = z.input<typeof agentInputSchema>;

/** Body for editing an agent; omitted fields keep their value. */
export const agentUpdateSchema = z
  .object({
    name: agentSchema.shape.name.optional(),
    models: agentModelsSchema.optional(),
    efforts: agentEffortsSchema.optional(),
    prompt: agentSchema.shape.prompt.optional(),
    eligibleStages: agentSchema.shape.eligibleStages.optional(),
    permissionOverrides: agentPermissionOverridesSchema.optional(),
  })
  .superRefine(refineModelEfforts);
export type AgentUpdate = z.infer<typeof agentUpdateSchema>;

/** Pipeline roles an agent can fill; `RoleAgents` holds one entry per role. */
export const AGENT_ROLES = [
  "planner",
  "planReviewers",
  "implementer",
  "codeReviewers",
  "summarizer",
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Roles that take several agents (a review panel). */
export const PANEL_ROLES = ["planReviewers", "codeReviewers"] as const satisfies AgentRole[];

/** Stage each role works in; the agent must list it in `eligibleStages`. */
export const ROLE_STAGES: Record<AgentRole, Stage> = {
  planner: "inform",
  planReviewers: "plan-review",
  implementer: "implement",
  codeReviewers: "code-review",
  summarizer: "summarize",
};

/**
 * What an agent may do in its worktree. `read-only`: read, search and safe git
 * (`git diff`, `git log`, `git show`, `git status`). `implement`: also edit files
 * and run shell commands, but never `git push`, `gh` or anything touching a remote.
 */
export const PERMISSION_PROFILES = ["read-only", "implement"] as const;
export const permissionProfileSchema = z.enum(PERMISSION_PROFILES);
export type PermissionProfile = z.infer<typeof permissionProfileSchema>;

/** Only the Implement stage edits code; every other stage is read-only. */
export function stagePermissionProfile(stage: Stage): PermissionProfile {
  return stage === "implement" ? "implement" : "read-only";
}

/**
 * Why an agent step runs Locked although its repo is set higher. `review`: a
 * Review PR task reads code someone else wrote. `unchecked-branch`: the PR
 * branch's ownership is not checked yet (or the check failed).
 * `foreign-branch`: the PR, or a commit on its branch, is not the user's.
 */
export const TRUST_FORCED_REASONS = ["review", "unchecked-branch", "foreign-branch"] as const;
export type TrustForcedReason = (typeof TRUST_FORCED_REASONS)[number];

/**
 * The trust an agent step runs under: its level, the Trusted extras, and
 * whether the level was forced below the repo's setting (with why).
 */
export interface AgentTrust {
  level: AgentTrustLevel;
  /** Trusted implement steps start the repo's project MCP servers. */
  projectMcp: boolean;
  /** Trusted implement steps run the repo's project hooks. */
  projectHooks: boolean;
  forced: boolean;
  forcedReason: TrustForcedReason | null;
}

/** Today's sandbox: what every agent ran under before trust levels existed. */
export const LOCKED_TRUST: AgentTrust = {
  level: "locked",
  projectMcp: false,
  projectHooks: false,
  forced: false,
  forcedReason: null,
};

/**
 * CLIs that, under Trusted, also load the user's own global agents, skills and
 * MCP servers, because the CLI has no way to load the repo's config without
 * the user's. Copilot CLI reads `~/.copilot` (its config dir) for both, so
 * isolating it would also hide the user's login. The settings copy and the
 * steps they run warn about it.
 */
export const TRUSTED_LOADS_GLOBAL_CONFIG: readonly AgentCli[] = ["copilot"];

/** Git commands a read-only agent may run: they only read history and the working tree. */
export const SAFE_GIT_COMMANDS = ["git diff", "git log", "git show", "git status"] as const;

/**
 * Commands that reach a remote or change remote configuration, plus the git
 * forms that could hide one (`git -C <dir> push`, `git -c alias.x=push x`, a
 * configured alias). Denied for every profile: the harness alone pushes, after
 * the user confirms.
 */
export const REMOTE_COMMANDS = [
  "git push",
  "git pull",
  "git fetch",
  "git remote",
  "git clone",
  "git ls-remote",
  "git submodule",
  "git config",
  "git -C",
  "git -c",
  "gh",
] as const;

export const tagSchema = z.object({ name, position: z.int().nonnegative() });
export type Tag = z.infer<typeof tagSchema>;

/** A finding tag as reviewers write it: lower-case words joined by hyphens, e.g. `code-quality`. */
export const tagNameSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    "Tags are lower-case words joined by hyphens, e.g. code-quality",
  )
  .max(40, "Tags are at most 40 characters");

/** Body for replacing the tag list; the order is the display order. */
export const tagListInputSchema = z.object({
  tags: z
    .array(tagNameSchema)
    .refine((tags) => new Set(tags).size === tags.length, "Each tag can be listed only once"),
});
export type TagListInput = z.infer<typeof tagListInputSchema>;

/** Agent ids chosen per pipeline role. */
export const roleAgentsSchema = z.object({
  planner: id.optional(),
  planReviewers: z.array(id).optional(),
  implementer: id.optional(),
  codeReviewers: z.array(id).optional(),
  summarizer: id.optional(),
});
export type RoleAgents = z.infer<typeof roleAgentsSchema>;

/** Per-agent CLI choices on one task, by agent id; agents not listed run on the task's CLI. */
export const agentClisSchema = z.record(id, agentCliSchema);
export type AgentClis = z.infer<typeof agentClisSchema>;

/** The CLI a task runs one of its agents on. */
export function agentCliFor(
  task: { cli: AgentCli; agentClis: AgentClis },
  agentId: string,
): AgentCli {
  return task.agentClis[agentId] ?? task.cli;
}

/** The repo's environment variables for `cli`; undefined when it sets none. */
export function cliEnvFor(
  repo: { cliEnv: CliEnv },
  cli: AgentCli,
): Record<string, string> | undefined {
  const env = repo.cliEnv[cli];
  return env && Object.keys(env).length > 0 ? env : undefined;
}

/**
 * `cliEnv` with `change` applied to its CLI only: the `unset` names removed,
 * then each `set` variable assigned. A CLI left without variables is dropped;
 * the other CLIs keep their objects.
 */
export function mergeCliEnv(
  cliEnv: CliEnv,
  change: Pick<RepoCliEnvChange, "cli" | "set" | "unset">,
): CliEnv {
  const vars: Record<string, string> = { ...cliEnv[change.cli] };
  for (const name of change.unset ?? []) delete vars[name];
  for (const { name, value } of change.set ?? []) vars[name] = value;
  const next: CliEnv = { ...cliEnv };
  if (Object.keys(vars).length > 0) next[change.cli] = vars;
  else delete next[change.cli];
  return next;
}

/** Body for checking an agent CLI with a repo's (possibly unsaved) environment. */
export const cliCheckInputSchema = z.object({
  cli: agentCliSchema,
  env: cliEnvVarsSchema,
  /** Also send one short read-only prompt, which uses a little quota. */
  prompt: z.boolean().default(false),
});
export type CliCheckInput = z.infer<typeof cliCheckInputSchema>;

/** One step of a CLI check: a command run, or the test prompt. */
export const cliCheckStepSchema = z.object({
  label: z.string(),
  /** What ran, as a user would type it (e.g. `claude auth status`). */
  command: z.string(),
  ok: z.boolean(),
  exitCode: z.int().nullable(),
  /** Combined stdout and stderr, ANSI-stripped and capped. */
  output: z.string(),
  durationMs: z.int().min(0),
});
export type CliCheckStep = z.infer<typeof cliCheckStepSchema>;

/**
 * A repo variable whose value changed when expanded, or that referred to an
 * unset variable. `value` is null when it may hold a secret.
 */
export const cliCheckEnvVarSchema = z.object({
  name: z.string(),
  value: z.string().nullable(),
  /** Referenced variables that are not set in blackwall's environment. */
  unknown: z.array(z.string()),
});
export type CliCheckEnvVar = z.infer<typeof cliCheckEnvVarSchema>;

export const cliCheckResultSchema = z.object({
  cli: agentCliSchema,
  /** The repo's variables as expanded, where that differs from what was typed. */
  env: z.array(cliCheckEnvVarSchema),
  steps: z.array(cliCheckStepSchema),
});
export type CliCheckResult = z.infer<typeof cliCheckResultSchema>;

/** The files a speech model of each kind needs, by the recognizer config field they fill. */
export const VOICE_MODEL_FILES = {
  moonshine: ["preprocessor", "encoder", "uncachedDecoder", "cachedDecoder", "tokens"],
  whisper: ["encoder", "decoder", "tokens"],
} as const;
export type VoiceModelKind = keyof typeof VOICE_MODEL_FILES;

/** A downloadable sherpa-onnx speech model: its release archive and the files in it. */
export type VoiceModelSpec = {
  [K in VoiceModelKind]: {
    label: string;
    /** Release archive name under sherpa-onnx's `asr-models`, and the folder it unpacks to. */
    archive: string;
    kind: K;
    files: Record<(typeof VOICE_MODEL_FILES)[K][number], string>;
    /** Download size, roughly. */
    approxMb: number;
  };
}[VoiceModelKind];

/** The speech models voice control can use, by id. The single place to fix archive file names. */
export const VOICE_MODELS = {
  "moonshine-tiny-en": {
    label: "Moonshine tiny (English)",
    archive: "sherpa-onnx-moonshine-tiny-en-int8",
    kind: "moonshine",
    files: {
      preprocessor: "preprocess.onnx",
      encoder: "encode.int8.onnx",
      uncachedDecoder: "uncached_decode.int8.onnx",
      cachedDecoder: "cached_decode.int8.onnx",
      tokens: "tokens.txt",
    },
    approxMb: 100,
  },
  "whisper-small": {
    label: "Whisper small (multilingual)",
    archive: "sherpa-onnx-whisper-small",
    kind: "whisper",
    files: {
      encoder: "small-encoder.int8.onnx",
      decoder: "small-decoder.int8.onnx",
      tokens: "small-tokens.txt",
    },
    approxMb: 610,
  },
} as const satisfies Record<string, VoiceModelSpec>;
export type VoiceModelId = keyof typeof VOICE_MODELS;
export const VOICE_MODEL_IDS = Object.keys(VOICE_MODELS) as [VoiceModelId, ...VoiceModelId[]];
export const DEFAULT_VOICE_MODEL: VoiceModelId = "moonshine-tiny-en";
export const voiceModelIdSchema = z.enum(VOICE_MODEL_IDS);
/** Where sherpa-onnx publishes the speech model archives: `<releases>/<archive>.tar.bz2`. */
export const VOICE_MODEL_RELEASES =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";

/** `KeyboardEvent.code`s a hold-to-talk key may use. */
export const VOICE_HOTKEY_CODES: readonly string[] = [
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  "Space",
];

/** A chord that a hold-to-talk key may not be; an omitted flag matches either state. */
export interface ReservedHotkey {
  code: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
}

const MOD_RESERVED_CODES = [
  // Window, reload, quit and Hide chords of browsers and Electron's default menu.
  "KeyW",
  "KeyT",
  "KeyN",
  "KeyQ",
  "KeyR",
  "KeyM",
  "KeyH",
  // Edit chords: the desktop hook does not swallow keys, so these would act in the foreground app too.
  "KeyA",
  "KeyC",
  "KeyV",
  "KeyX",
  "KeyZ",
  "KeyY",
  // Devtools (with Shift) and reset zoom.
  "KeyI",
  "Digit0",
  // blackwall's own shortcuts: save settings (`settings/parts.tsx`) and search (`search.ts`).
  "KeyS",
  "KeyK",
];

/**
 * Chords a hold-to-talk key may not be: browser chords a page cannot block,
 * Electron's default-menu accelerators and blackwall's own ⌘/Ctrl shortcuts.
 * Add every new app-level ⌘/Ctrl shortcut here.
 */
export const RESERVED_HOTKEYS: readonly ReservedHotkey[] = [
  ...MOD_RESERVED_CODES.flatMap((code) => [
    { code, ctrl: true, alt: false, meta: false },
    { code, meta: true, alt: false, ctrl: false },
  ]),
  // macOS devtools and Hide Others.
  { code: "KeyI", alt: true, meta: true, ctrl: false },
  { code: "KeyH", alt: true, meta: true, ctrl: false },
  // Browser fullscreen and devtools.
  { code: "F11", ctrl: false, alt: false, shift: false, meta: false },
  { code: "F12", ctrl: false, alt: false, shift: false, meta: false },
  // Closes the window on Windows.
  { code: "F4", alt: true, ctrl: false, meta: false },
];

export const voiceHotkeyObjectSchema = z.object({
  code: z.enum(VOICE_HOTKEY_CODES),
  ctrl: z.boolean(),
  alt: z.boolean(),
  shift: z.boolean(),
  meta: z.boolean(),
});

/** True when `hotkey` is one of {@link RESERVED_HOTKEYS}. */
export function isReservedHotkey(hotkey: z.infer<typeof voiceHotkeyObjectSchema>): boolean {
  return RESERVED_HOTKEYS.some(
    (reserved) =>
      reserved.code === hotkey.code &&
      (reserved.ctrl === undefined || reserved.ctrl === hotkey.ctrl) &&
      (reserved.alt === undefined || reserved.alt === hotkey.alt) &&
      (reserved.shift === undefined || reserved.shift === hotkey.shift) &&
      (reserved.meta === undefined || reserved.meta === hotkey.meta),
  );
}

/**
 * The key held for push-to-talk. Letters, digits and Space need Ctrl, Alt or
 * Meta (Shift alone is normal typing); F-keys may go bare.
 */
export const voiceHotkeySchema = voiceHotkeyObjectSchema
  .refine((hotkey) => /^F\d+$/.test(hotkey.code) || hotkey.ctrl || hotkey.alt || hotkey.meta, {
    message: "Add Ctrl, Alt or ⌘ to letters, digits and Space",
  })
  .refine((hotkey) => !isReservedHotkey(hotkey), {
    message: "That key is reserved by the browser or the app",
  });
export type VoiceHotkey = z.infer<typeof voiceHotkeySchema>;

/** A hold-to-talk key for display, e.g. "Ctrl Alt Space", or "⌥⌘Space" on macOS. */
export function voiceHotkeyLabel(hotkey: VoiceHotkey, mac: boolean): string {
  const key = hotkey.code.replace(/^Key|^Digit/, "");
  if (mac) {
    return `${hotkey.ctrl ? "⌃" : ""}${hotkey.alt ? "⌥" : ""}${hotkey.shift ? "⇧" : ""}${hotkey.meta ? "⌘" : ""}${key}`;
  }
  return [
    hotkey.ctrl && "Ctrl",
    hotkey.alt && "Alt",
    hotkey.shift && "Shift",
    hotkey.meta && "Meta",
    key,
  ]
    .filter(Boolean)
    .join(" ");
}

export const DEFAULT_MAX_TASKS_PER_REPO = 3;
export const DEFAULT_MAX_BACKLOG_TASKS_PER_REPO = 1;
export const DEFAULT_GITHUB_ISSUES_REFRESH_SECONDS = 60;
export const MIN_GITHUB_ISSUES_REFRESH_SECONDS = 15;
export const MAX_GITHUB_ISSUES_REFRESH_SECONDS = 3600;

export const settingsSchema = z.object({
  roleDefaults: roleAgentsSchema.default({}),
  maxTasksPerRepo: z.int().min(1).max(20).default(DEFAULT_MAX_TASKS_PER_REPO),
  /** Whether the backlog runner promotes backlog items on its own (per repo switch on top). */
  backlogRunner: z.boolean().default(true),
  /** How many backlog-originated tasks may run at once in a repo without its own cap. */
  maxBacklogTasksPerRepo: backlogCapSchema.default(DEFAULT_MAX_BACKLOG_TASKS_PER_REPO),
  /** Hold a repo's backlog while one of its backlog tasks waits on the user. */
  stopBacklogOnNeedsYou: z.boolean().default(true),
  /** How often GitHub issue lists re-read GitHub, in seconds. */
  githubIssuesRefreshSeconds: z
    .int()
    .min(MIN_GITHUB_ISSUES_REFRESH_SECONDS)
    .max(MAX_GITHUB_ISSUES_REFRESH_SECONDS)
    .default(DEFAULT_GITHUB_ISSUES_REFRESH_SECONDS),
  /** The speech model voice control transcribes with. */
  voiceModel: voiceModelIdSchema.default(DEFAULT_VOICE_MODEL),
  /** The key held for push-to-talk; null when off. */
  voiceHotkey: voiceHotkeySchema.nullable().default(null),
});
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsInput = z.input<typeof settingsSchema>;

/** Settings other than the role defaults (which live under `/api/agents/role-defaults`). */
export const generalSettingsSchema = settingsSchema.omit({ roleDefaults: true });
export type GeneralSettings = z.infer<typeof generalSettingsSchema>;

/** How many backlog tasks may run at once in a repo: its own cap, else the global one. */
export function backlogCapFor(
  repo: Pick<Repo, "maxBacklogTasks"> | undefined,
  general: Pick<GeneralSettings, "maxBacklogTasksPerRepo">,
): number {
  return repo?.maxBacklogTasks ?? general.maxBacklogTasksPerRepo;
}

/** Body for editing the general settings; omitted fields keep their value. */
export const generalSettingsUpdateSchema = z.object({
  maxTasksPerRepo: settingsSchema.shape.maxTasksPerRepo.unwrap().optional(),
  backlogRunner: z.boolean().optional(),
  maxBacklogTasksPerRepo: settingsSchema.shape.maxBacklogTasksPerRepo.unwrap().optional(),
  stopBacklogOnNeedsYou: z.boolean().optional(),
  githubIssuesRefreshSeconds: settingsSchema.shape.githubIssuesRefreshSeconds.unwrap().optional(),
  voiceModel: voiceModelIdSchema.optional(),
  voiceHotkey: voiceHotkeySchema.nullable().optional(),
});
export type GeneralSettingsUpdate = z.infer<typeof generalSettingsUpdateSchema>;

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export const jiraIssueOriginSchema = z.object({
  kind: z.literal("jira-issue"),
  key: z.string().regex(JIRA_KEY_PATTERN, "Expected a Jira key like ABC-123"),
  connectionId: id.nullable(),
});

export const pullRequestStackSchema = z.object({
  prs: z.array(z.int().positive()).min(2),
});
export type PullRequestStack = z.infer<typeof pullRequestStackSchema>;

export const githubPrOriginSchema = z.object({
  kind: z.literal("github-pr"),
  url: z.url(),
  owner: name,
  repo: name,
  number: z.int().positive(),
  connectionId: id.nullable(),
  /**
   * PRs of the stack this PR belonged to when it was added, bottom first; the
   * first is the stack's id. Set by the server only; client-sent values are dropped.
   */
  stack: pullRequestStackSchema.optional(),
});

/** A GitHub/GHE issue: worked on a new branch like a Jira issue, delivered as a PR that closes it. */
export const githubIssueOriginSchema = z.object({
  kind: z.literal("github-issue"),
  url: z.url(),
  owner: name,
  repo: name,
  number: z.int().positive(),
  connectionId: id.nullable(),
});

export const freeTextOriginSchema = z.object({ kind: z.literal("free-text") });

export const taskOriginSchema = z.discriminatedUnion("kind", [
  jiraIssueOriginSchema,
  githubPrOriginSchema,
  githubIssueOriginSchema,
  freeTextOriginSchema,
]);
export type TaskOrigin = z.infer<typeof taskOriginSchema>;

/** A Jira or GitHub origin's short reference: the Jira key, or `owner/repo#number`. */
export function originRef(origin: Exclude<TaskOrigin, { kind: "free-text" }>): string {
  return origin.kind === "jira-issue"
    ? origin.key
    : `${origin.owner}/${origin.repo}#${origin.number}`;
}

/** A registry repo plus the task's own worktree and branch (set once created). */
export const workspaceSchema = z.object({
  repoId: id,
  branch: z.string().nullable(),
  /**
   * PR tasks: the pull request's base branch when the worktree was created,
   * where its diffs fork from. Null for other tasks and older PR tasks.
   */
  baseBranch: z.string().nullable(),
  /**
   * PR tasks: the task's own local branch checked out in its worktree,
   * tracking `branch` on origin; null when the worktree is on `branch` itself
   * (other tasks, older PR tasks).
   */
  localBranch: z.string().nullable(),
  worktreePath: z.string().nullable(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** PR tasks need a mode; other origins must not have one. */
function checkMode(
  value: { origin: TaskOrigin; mode: PrMode | null | undefined },
  ctx: z.RefinementCtx,
): void {
  const isPr = value.origin.kind === "github-pr";
  if (isPr && value.mode == null) {
    ctx.addIssue({ code: "custom", path: ["mode"], message: "PR tasks need a mode" });
  } else if (!isPr && value.mode != null) {
    ctx.addIssue({ code: "custom", path: ["mode"], message: "Only PR tasks have a mode" });
  }
}

/** PR tasks always work in a worktree of their own. */
function checkInRepo(
  value: { origin: TaskOrigin; inRepo?: boolean | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.inRepo && value.origin.kind === "github-pr") {
    ctx.addIssue({ code: "custom", path: ["inRepo"], message: "PR tasks always use a worktree" });
  }
}

/** Only PR and issue tasks choose to run alongside another task on the same pull request or issue. */
function checkParallel(
  value: { origin: TaskOrigin; parallel?: boolean | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.parallel && value.origin.kind === "free-text") {
    ctx.addIssue({
      code: "custom",
      path: ["parallel"],
      message: "Only PR and issue tasks can run alongside another task",
    });
  }
}

export const taskSchema = z
  .object({
    id,
    title: name,
    origin: taskOriginSchema,
    /** PR tasks only. */
    mode: prModeSchema.nullable(),
    /** PR tasks only: whether the branch holds only the user's commits; null for other tasks. */
    prBranch: prBranchSchema.nullable(),
    ...workspaceSchema.shape,
    /**
     * Works on its branch in the repo's own folder (`worktreePath` is the
     * repo's path) instead of a separate worktree. Never set for PR tasks.
     */
    inRepo: z.boolean(),
    /** Runs even while another task on the same branch, pull request or issue runs; chosen when the task is started. */
    parallel: z.boolean(),
    /**
     * Set when archiving removed (or partly removed) the task's worktree. Its
     * head is kept at `refs/blackwall/archived/<id>`, diffs read through that
     * ref, and reopening the task rebuilds the worktree from it. A leftover
     * `worktreePath` is never used as a live workspace while this is set.
     */
    worktreeRemovedAt: timestamp.nullable(),
    status: taskStatusSchema,
    /** Current pipeline stage; null before the first step starts. */
    stage: stageSchema.nullable(),
    /** What the task waits on while `needs-you`; null otherwise. */
    gate: gateSchema.nullable(),
    /**
     * Why the task failed, or why an `interrupted` one stopped (a usage limit,
     * or {@link TASK_STOPPED_ERROR}); null otherwise.
     */
    error: z.string().nullable(),
    triageMode: triageModeSchema,
    agents: roleAgentsSchema,
    /** CLI the agents run on: the repo's default CLI when the task was created. */
    cli: agentCliSchema,
    /** Agents run on another CLI than `cli`, chosen on the new task form. */
    agentClis: agentClisSchema,
    /**
     * Repos the read-only agents may read: the repo's reference repos when the
     * task was created, or the form's choice.
     */
    referenceRepoIds: z.array(id),
    deliveryTargets: z.array(deliveryTargetSchema),
    /** True while the confirmed delivery actions run at finish (or a Review PR's review posts); the task stays `needs-you` at its gate meanwhile. */
    delivering: z.boolean(),
    freeText: z.string(),
    plan: z.string().nullable(),
    /** The summarizer's final summary (changes, decisions, leftover findings); null until Summarize. */
    summary: z.string().nullable(),
    /** Brief, outward summary of the behavioural/visual change; the body of PRs and comments at finish. Null until Summarize. */
    shortSummary: z.string().nullable(),
    /** Commit message for the optional squash at finish, written with the summary. */
    squashMessage: z.string().nullable(),
    /** Follow-up tasks the summarizer proposed; offered at finish as `create-tasks`. */
    followUps: z.array(followUpSchema),
    /**
     * The task this one was split from at plan approval; null for a task that
     * is not a subtask, or whose parent was deleted.
     */
    parentTaskId: id.nullable(),
    /**
     * The subtasks the planner split the plan into, one per repo; empty when
     * the plan is not split. Approving the plan starts them and the task waits.
     */
    subtasks: z.array(subtaskSchema),
    /** Set when the user archives a done task; hidden from the Inbox and the backlog view's lists. */
    archivedAt: timestamp.nullable(),
    /** CI on the commit the task last pushed to a GitHub/GHE remote; null when not watched. */
    ci: taskCiSchema.nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .superRefine((value, ctx) => {
    checkMode(value, ctx);
    checkInRepo(value, ctx);
  });
export type Task = z.infer<typeof taskSchema>;

/**
 * The trust a task's agents run under. A Locked repo runs Locked. Otherwise
 * any task that runs code the user didn't write is forced Locked: a Review PR
 * task (`review`), and a work PR task whose branch is not known to hold only
 * the user's commits (`unchecked-branch` until checked, `foreign-branch` when
 * it doesn't; a PR task with no state recorded counts as unchecked). Every
 * other task runs at the repo's level. `forced` means
 * "lower than the repo's setting", so a Locked repo is never forced.
 */
export function effectiveTrust(
  repo: Pick<Repo, "agentTrust" | "trustProjectMcp" | "trustProjectHooks">,
  task: Pick<Task, "origin" | "mode" | "prBranch">,
): AgentTrust {
  if (repo.agentTrust === "locked") return LOCKED_TRUST;
  const isPr = task.origin.kind === "github-pr";
  const forcedReason: TrustForcedReason | null =
    task.mode === "review"
      ? "review"
      : task.prBranch === "foreign"
        ? "foreign-branch"
        : // A PR task without a recorded check fails closed too.
          task.prBranch === "unchecked" || (isPr && task.prBranch !== "owned")
          ? "unchecked-branch"
          : null;
  if (forcedReason) return { ...LOCKED_TRUST, forced: true, forcedReason };
  return {
    level: repo.agentTrust,
    projectMcp: repo.agentTrust === "trusted" && repo.trustProjectMcp,
    projectHooks: repo.agentTrust === "trusted" && repo.trustProjectHooks,
    forced: false,
    forcedReason: null,
  };
}

/**
 * Whether a done task's CI failed and it is still listed: it shows under
 * Needs you with a Fix CI action until it is archived.
 */
export function ciNeedsYou(task: Pick<Task, "status" | "archivedAt" | "ci">): boolean {
  return task.status === "done" && !task.archivedAt && task.ci?.state === "failed";
}

/** A comment the user wrote (or kept) for a GitHub issue task's issue. */
export const issueCommentInputSchema = z.object({ body: z.string().trim().min(1) });
export type IssueCommentInput = z.infer<typeof issueCommentInputSchema>;

/** Only GitHub issue tasks comment on their issue when work starts. */
function checkStartComment(
  value: { origin: TaskOrigin; startComment?: IssueCommentInput | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.startComment && value.origin.kind !== "github-issue") {
    ctx.addIssue({
      code: "custom",
      path: ["startComment"],
      message: "Only GitHub issue tasks comment when work starts",
    });
  }
}

/** Only GitHub issue tasks assign their issue to the user. */
function checkAssignToMe(
  value: { origin: TaskOrigin; assignToMe?: boolean | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.assignToMe && value.origin.kind !== "github-issue") {
    ctx.addIssue({
      code: "custom",
      path: ["assignToMe"],
      message: "Only GitHub issue tasks can be assigned",
    });
  }
}

/** New task form / `POST /api/tasks` body. */
export const newTaskInputSchema = z
  .object({
    origin: taskOriginSchema,
    mode: prModeSchema.nullable().default(null),
    repoId: id,
    /** Derived from the origin when omitted. */
    title: name.optional(),
    freeText: z.string().default(""),
    agents: roleAgentsSchema.default({}),
    /** Agents to run on another CLI than the repo's default. */
    agentClis: agentClisSchema.default({}),
    /** Reference repos for the task; null uses the repo's. */
    referenceRepoIds: referenceRepoIdsSchema.nullable().default(null),
    triageMode: triageModeSchema.default("intervene"),
    /** Work in the repo's own folder instead of a worktree; not for PR tasks. */
    inRepo: z.boolean().default(false),
    /**
     * GitHub issue tasks only: a comment the user confirmed, posted on the
     * issue when the task is created. Omitted: nothing is posted.
     */
    startComment: issueCommentInputSchema.optional(),
    /** GitHub issue tasks only: assign the issue to the token's user when the task is created. */
    assignToMe: z.boolean().optional(),
    /** PR and issue tasks only: run even while another task on the same PR or issue runs; omitted waits. */
    parallel: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    checkMode(value, ctx);
    if (value.origin.kind === "free-text" && value.freeText.trim() === "") {
      ctx.addIssue({ code: "custom", path: ["freeText"], message: "Describe the task" });
    }
    checkStartComment(value, ctx);
    checkAssignToMe(value, ctx);
    checkInRepo(value, ctx);
    checkParallel(value, ctx);
  });
export type NewTaskInput = z.input<typeof newTaskInputSchema>;

// ---------------------------------------------------------------------------
// Backlog
// ---------------------------------------------------------------------------

const backlogTitle = name.max(MAX_TITLE_CHARS);
const backlogDependsOn = z
  .array(id)
  .refine((ids) => new Set(ids).size === ids.length, "Each dependency can be listed only once");

/** Blackwall items need a description, like Blackwall tasks. */
function checkBacklogText(
  value: { origin: TaskOrigin; freeText: string },
  ctx: z.RefinementCtx,
): void {
  if (value.origin.kind === "free-text" && value.freeText.trim() === "") {
    ctx.addIssue({ code: "custom", path: ["freeText"], message: "Describe the task" });
  }
}

/**
 * Work parked in a repo's backlog. It is not a task until promoted, by the
 * user or the backlog runner; promotion creates a normal queued task.
 */
export const backlogItemSchema = z
  .object({
    id,
    repoId: id,
    title: backlogTitle,
    origin: taskOriginSchema,
    /** PR origins only. */
    mode: prModeSchema.nullable(),
    freeText: z.string(),
    agents: roleAgentsSchema,
    /** Agents to run on another CLI than the repo's default once promoted. */
    agentClis: agentClisSchema,
    /** Reference repos for the task once promoted; null follows the repo's until then. */
    referenceRepoIds: z.array(id).nullable(),
    triageMode: triageModeSchema,
    /** The task it becomes works in the repo's own folder instead of a worktree. */
    inRepo: z.boolean(),
    /** Manual order in the repo's backlog. */
    position: z.int(),
    /** Backlog items (same repo) that must be done first. */
    dependsOn: z.array(id),
    status: backlogStatusSchema,
    /** The task it was promoted to; null until promoted (or once that task is deleted). */
    taskId: id.nullable(),
    /** The task that proposed it as a follow-up; null otherwise (or once that task is deleted). */
    sourceTaskId: id.nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .superRefine((value, ctx) => {
    checkMode(value, ctx);
    checkInRepo(value, ctx);
  });
export type BacklogItem = z.infer<typeof backlogItemSchema>;

/** A backlog item as listed: in pick order, with the dependencies holding it back. */
export const backlogItemViewSchema = z.intersection(
  backlogItemSchema,
  z.object({
    blocked: z.boolean(),
    /** Unmet dependency ids, including ones that no longer exist. */
    blockedBy: z.array(id),
  }),
);
export type BacklogItemView = z.infer<typeof backlogItemViewSchema>;

/**
 * `POST /api/repos/:repoId/backlog` body. Backlog items run unattended, hence `intervene`.
 * Without a title the server uses the Jira summary, PR or issue title, or a fallback. With
 * `start` the item is promoted at once when the repo's backlog runner is on and
 * its dependencies are done.
 */
export const newBacklogItemInputSchema = z
  .object({
    origin: taskOriginSchema,
    mode: prModeSchema.nullable().default(null),
    title: backlogTitle.optional(),
    freeText: z.string().default(""),
    agents: roleAgentsSchema.default({}),
    agentClis: agentClisSchema.default({}),
    /** Null follows the repo's reference repos until the item is promoted. */
    referenceRepoIds: referenceRepoIdsSchema.nullable().default(null),
    triageMode: triageModeSchema.default("intervene"),
    /** Work in the repo's own folder instead of a worktree once promoted; not for PR items. */
    inRepo: z.boolean().default(false),
    dependsOn: backlogDependsOn.default([]),
    /** Not stored: whether to promote the item at once when the runner would. */
    start: z.boolean().default(false),
    /**
     * Not stored, GitHub issue items only: a comment the user confirmed,
     * posted on the issue only when the item is promoted at once (`start`).
     */
    startComment: issueCommentInputSchema.optional(),
    /**
     * Not stored, PR items only: false links the PR to its stack but adds no
     * Review PR items for the other PRs; omitted adds them.
     */
    stackSiblings: z.boolean().optional(),
    /**
     * Not stored, PR and issue items only: as for tasks, run even while another
     * task on the same PR or issue runs; applied only when the item starts at
     * once (`start`).
     */
    parallel: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    checkMode(value, ctx);
    checkBacklogText(value, ctx);
    checkStartComment(value, ctx);
    checkInRepo(value, ctx);
    checkParallel(value, ctx);
  });
export type NewBacklogItemInput = z.input<typeof newBacklogItemInputSchema>;

/** `PATCH /api/repos/:repoId/backlog/:id` body; omitted fields keep their value. */
export const updateBacklogItemInputSchema = z.object({
  title: backlogTitle.optional(),
  freeText: z.string().optional(),
  dependsOn: backlogDependsOn.optional(),
  /** Hold an item back or release it; promotion happens through `run`. */
  status: z.enum(["waiting", "paused"]).optional(),
  agents: roleAgentsSchema.optional(),
  agentClis: agentClisSchema.optional(),
  referenceRepoIds: referenceRepoIdsSchema.nullable().optional(),
  triageMode: triageModeSchema.optional(),
  /** Work in the repo's own folder once promoted; refused for PR items. */
  inRepo: z.boolean().optional(),
});
export type UpdateBacklogItemInput = z.infer<typeof updateBacklogItemInputSchema>;

/** `POST /api/repos/:repoId/backlog/reorder` body: the repo's item ids in their new order. */
export const reorderBacklogInputSchema = z.object({
  ids: z
    .array(id)
    .refine((ids) => new Set(ids).size === ids.length, "Each item can be listed only once"),
});
export type ReorderBacklogInput = z.infer<typeof reorderBacklogInputSchema>;

/**
 * A repo's backlog runner: switched on or off for the repo, and halted when
 * one of its backlog tasks failed (the user resumes it).
 */
export const repoBacklogRunnerSchema = z.object({
  enabled: z.boolean().default(true),
  /** The failed backlog task that halted the runner; null when not halted. */
  haltedTaskId: id.nullable().default(null),
  haltedAt: timestamp.nullable().default(null),
  /**
   * Agents make every decision for the repo's backlog tasks: they answer
   * their own questions, approve plans and triage, and finish by merging
   * into the local default branch and creating follow-ups. Local only: it
   * never pushes, opens PRs or posts anywhere. Off by default.
   */
  autonomous: z.boolean().default(false),
  /**
   * When the repo's queue has nothing left to start, the runner imports the
   * open GitHub issues of the repo's `origin` as backlog items, one at a
   * time. It never assigns or comments on them. Off by default.
   */
  includeRemoteIssues: z.boolean().default(false),
});
export type RepoBacklogRunner = z.infer<typeof repoBacklogRunnerSchema>;

/** `PATCH /api/repos/:repoId/backlog/runner` body: at least one field. */
export const repoBacklogRunnerUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    autonomous: z.boolean().optional(),
    includeRemoteIssues: z.boolean().optional(),
  })
  .refine(
    (input) =>
      input.enabled !== undefined ||
      input.autonomous !== undefined ||
      input.includeRemoteIssues !== undefined,
    "Set enabled, autonomous or includeRemoteIssues",
  );
export type RepoBacklogRunnerUpdate = z.infer<typeof repoBacklogRunnerUpdateSchema>;

/** An agent CLI's usage limit: paused until its quota resets, or null when usable. */
export const quotaStateSchema = z.object({
  cli: agentCliSchema,
  pausedUntil: timestamp.nullable(),
});
export type QuotaState = z.infer<typeof quotaStateSchema>;

/** Body for looking up a pasted pull request link on the new task form. */
export const pullRequestLookupInputSchema = z.object({ url: z.string().trim().min(1) });
export type PullRequestLookupInput = z.infer<typeof pullRequestLookupInputSchema>;

/** A pull request link resolved against the GitHub connections and the repo registry. */
export const pullRequestLookupSchema = z.object({
  /** The task origin for the PR; `connectionId` is null when no connection exists for its host. */
  origin: githubPrOriginSchema,
  /** The registered repo whose `origin` remote is the PR's repo; null: ask the user to register it. */
  repoId: id.nullable(),
});
export type PullRequestLookup = z.infer<typeof pullRequestLookupSchema>;

/** Body for looking up the stack of a pull request before adding it. */
export const pullRequestStackLookupInputSchema = z.object({ url: z.string().trim().min(1) });
export type PullRequestStackLookupInput = z.infer<typeof pullRequestStackLookupInputSchema>;

/** The open PRs of a pull request's stack, bottom first; empty when it is not stacked. */
export const pullRequestStackLookupSchema = z.object({
  prs: z.array(z.object({ number: z.number().int(), title: z.string(), url: z.string() })),
});
export type PullRequestStackLookup = z.infer<typeof pullRequestStackLookupSchema>;

/** Body for looking up a pasted GitHub issue link on the new task form. */
export const issueLookupInputSchema = z.object({ url: z.string().trim().min(1) });
export type IssueLookupInput = z.infer<typeof issueLookupInputSchema>;

/** A GitHub issue link resolved against the GitHub connections and the repo registry. */
export const issueLookupSchema = z.object({
  /** The task origin for the issue; `connectionId` is null when no connection exists for its host. */
  origin: githubIssueOriginSchema,
  /** The registered repo whose `origin` remote is the issue's repo; null: the user picks one. */
  repoId: id.nullable(),
});
export type IssueLookup = z.infer<typeof issueLookupSchema>;

/**
 * An open pull request waiting on the user's review on one GitHub/GHE host:
 * review requested from the user or one of their teams, not a draft and not
 * approved by anyone.
 */
export const reviewRequestSchema = z.object({
  /** Host of the connection it came from (`github.com`, `acme.ghe.com`). */
  host: z.string(),
  owner: z.string(),
  repo: z.string(),
  number: z.int(),
  title: z.string(),
  url: z.url(),
  /** Author's login; null for a deleted account. */
  author: z.string().nullable(),
  updatedAt: timestamp,
  /** GitHub's review decision; null when the repo requires no reviews. */
  reviewDecision: z.enum(["review-required", "changes-requested"]).nullable(),
  /** The registered repo whose `origin` remote is the PR's repository; null: not registered. */
  repoId: id.nullable(),
  /** The connection for the PR's host; null when none matches. */
  connectionId: id.nullable(),
});
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

/** `GET /api/pull-requests/review-requests`: every host's rows, newest first, and the hosts that failed. */
export const reviewRequestsSchema = z.object({
  pullRequests: reviewRequestSchema.array(),
  errors: z.object({ host: z.string(), message: z.string() }).array(),
});
export type ReviewRequests = z.infer<typeof reviewRequestsSchema>;

/** GitHub's review decision on a pull request the user wrote; null when the repo requires no reviews. */
export const myPullRequestReviewDecisionSchema = z
  .enum(["approved", "review-required", "changes-requested"])
  .nullable();

/**
 * A reviewer with write access whose latest opinionated review approved the
 * pull request or asked for changes. `name` is their GitHub display name,
 * null when unset (show `login` then).
 */
export const pullRequestReviewerSchema = z.object({
  login: z.string(),
  name: z.string().nullable(),
  state: z.enum(["approved", "changes-requested"]),
});
export type PullRequestReviewer = z.infer<typeof pullRequestReviewerSchema>;

/** The head commit's checks rolled up; null when it has none GitHub can roll up. */
export const myPullRequestChecksSchema = z.enum(["pending", "passed", "failed"]).nullable();

/** How a pull request is merged on GitHub. */
export const MERGE_METHODS = ["merge", "squash", "rebase"] as const;
export const mergeMethodSchema = z.enum(MERGE_METHODS);
export type MergeMethod = z.infer<typeof mergeMethodSchema>;

/** An open pull request the user wrote on one GitHub/GHE host, drafts included. */
export const myPullRequestSchema = z.object({
  /** Host of the connection it came from (`github.com`, `acme.ghe.com`). */
  host: z.string(),
  owner: z.string(),
  repo: z.string(),
  number: z.int(),
  title: z.string(),
  url: z.url(),
  updatedAt: timestamp,
  draft: z.boolean(),
  reviewDecision: myPullRequestReviewDecisionSchema,
  reviewers: pullRequestReviewerSchema.array(),
  checks: myPullRequestChecksSchema,
  /**
   * The newest review or comment by someone other than the user and not a
   * bot, ISO 8601; null when there is none.
   */
  activityAt: z.string().nullable(),
  headSha: z.string(),
  /** The registered repo whose `origin` remote is the PR's repository; null: not registered. */
  repoId: id.nullable(),
  /** The connection for the PR's host; null when none matches. */
  connectionId: id.nullable(),
});
export type MyPullRequest = z.infer<typeof myPullRequestSchema>;

/** `GET /api/pull-requests/mine`: every host's rows, newest first, and the hosts that failed. */
export const myPullRequestsSchema = z.object({
  pullRequests: myPullRequestSchema.array(),
  errors: z.object({ host: z.string(), message: z.string() }).array(),
});
export type MyPullRequests = z.infer<typeof myPullRequestsSchema>;

/** Body of `POST /api/pull-requests/merge`: merge only if the head is still `sha`. */
export const mergePullRequestInputSchema = z.object({
  url: z.string().trim().min(1),
  method: mergeMethodSchema,
  sha: z.string().trim().min(1),
});
export type MergePullRequestInput = z.infer<typeof mergePullRequestInputSchema>;

/** `POST /api/pull-requests/merge`: the merge commit and the blackwall tasks it finished. */
export const mergePullRequestResultSchema = z.object({
  sha: z.string(),
  merged: z.boolean(),
  finishedTaskIds: id.array(),
});
export type MergePullRequestResult = z.infer<typeof mergePullRequestResultSchema>;

/** An open issue assigned to the user on one GitHub/GHE host. */
export const assignedIssueSchema = z.object({
  /** Host of the connection it came from (`github.com`, `acme.ghe.com`). */
  host: z.string(),
  owner: z.string(),
  repo: z.string(),
  number: z.int(),
  title: z.string(),
  url: z.url(),
  /** Author's login; null for a deleted account. */
  author: z.string().nullable(),
  updatedAt: timestamp,
  /** The registered repo whose `origin` remote is the issue's repository; null: not registered. */
  repoId: id.nullable(),
  /** The connection for the issue's host; null when none matches. */
  connectionId: id.nullable(),
});
export type AssignedIssue = z.infer<typeof assignedIssueSchema>;

/** `GET /api/issues/assigned`: every host's rows, newest first, and the hosts that failed. */
export const assignedIssuesSchema = z.object({
  issues: assignedIssueSchema.array(),
  errors: z.object({ host: z.string(), message: z.string() }).array(),
});
export type AssignedIssues = z.infer<typeof assignedIssuesSchema>;

/** Longest issue description excerpt carried on a listed issue row. */
export const ISSUE_EXCERPT_CHARS = 300;

/** An issue description's opening, whitespace collapsed, cut to `max` chars with `…`. */
export function issueExcerpt(text: string | null | undefined, max = ISSUE_EXCERPT_CHARS): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** An open issue in a repo's GitHub/GHE repository, whoever it is assigned to. */
export const repoIssueSchema = assignedIssueSchema.extend({
  /** Logins of the issue's assignees; empty when unassigned. */
  assignees: z.string().array(),
  /** Label names. */
  labels: z.string().array(),
  /** The description's opening as plain text, at most `ISSUE_EXCERPT_CHARS`. */
  excerpt: z.string(),
});
export type RepoIssue = z.infer<typeof repoIssueSchema>;

/**
 * `GET /api/issues/repo/:repoId`: the repo's open issues, at most the 100 most
 * recently updated, newest first, and the host when it failed.
 */
export const repoIssuesSchema = z.object({
  issues: repoIssueSchema.array(),
  errors: z.object({ host: z.string(), message: z.string() }).array(),
});
export type RepoIssues = z.infer<typeof repoIssuesSchema>;

/** An open issue in a repo's Jira project, unassigned or assigned to the user. */
export const repoJiraIssueSchema = z.object({
  /** Host of the Jira site it came from (`acme.atlassian.net`). */
  host: z.string(),
  key: z.string().regex(JIRA_KEY_PATTERN),
  title: z.string(),
  /** The issue's `/browse/<key>` link. */
  url: z.url(),
  /** Issue type name (`Bug`, `Story`); null when Jira sends none. */
  issueType: z.string().nullable(),
  /** Status name; null when Jira sends none. */
  status: z.string().nullable(),
  /** Reporter's display name; null when unknown. */
  author: z.string().nullable(),
  /** Assignee's display name; null when unassigned. */
  assignee: z.string().nullable(),
  /** Label names. */
  labels: z.string().array(),
  /** The description's opening as plain text, at most `ISSUE_EXCERPT_CHARS`. */
  excerpt: z.string(),
  updatedAt: timestamp,
  repoId: id,
  /** The Jira connection the issue was listed through. */
  connectionId: id,
});
export type RepoJiraIssue = z.infer<typeof repoJiraIssueSchema>;

/**
 * `GET /api/issues/jira/:repoId`: the open issues of the repo's Jira project,
 * unassigned or assigned to the user, at most the 100 most recently updated,
 * newest first, and the site when it failed.
 */
export const repoJiraIssuesSchema = z.object({
  issues: repoJiraIssueSchema.array(),
  errors: z.object({ host: z.string(), message: z.string() }).array(),
});
export type RepoJiraIssues = z.infer<typeof repoJiraIssuesSchema>;

/**
 * One round's changes on the task branch: the range Code review reviewed in
 * that round, or (`reviewed: false`) commits made since the last review.
 */
export const taskDiffSchema = z.object({
  /** Fix round: 0 for the first implementation. */
  round: z.int().nonnegative(),
  from: z.string(),
  to: z.string(),
  reviewed: z.boolean(),
  /** Unified diff (`git diff from to`). */
  diff: z.string(),
});
export type TaskDiff = z.infer<typeof taskDiffSchema>;

/** The task branch's whole diff, from its fork point to HEAD; the step-through comments on it. */
export const branchDiffSchema = taskDiffSchema.pick({ from: true, to: true, diff: true });
export type BranchDiff = z.infer<typeof branchDiffSchema>;

/**
 * An inline review thread already on a task's GitHub pull request: where the
 * root comment sits on the PR's current head, and every reply, oldest first.
 */
export const pullRequestThreadSchema = z.object({
  /** The root comment's id. */
  id: z.int(),
  path: z.string(),
  /** Line on the PR's current head; null once GitHub marks the thread outdated. */
  line: z.int().nullable(),
  /** First line of a multi-line comment. */
  startLine: z.int().nullable(),
  /** `LEFT` for the old side of the diff (deleted lines), `RIGHT` for the new. */
  side: z.enum(["LEFT", "RIGHT"]),
  outdated: z.boolean(),
  url: z.string().nullable(),
  comments: z
    .object({
      id: z.int(),
      author: z.string(),
      body: z.string(),
      createdAt: timestamp.nullable(),
    })
    .array(),
});
export type PullRequestThread = z.infer<typeof pullRequestThreadSchema>;

/**
 * `GET /api/tasks/:id/pr-comments`: the PR's inline review threads, or why
 * they couldn't be read (reported, not thrown, so polling stays quiet).
 */
export const pullRequestCommentsSchema = z.object({
  threads: pullRequestThreadSchema.array(),
  error: z.string().nullable(),
});
export type PullRequestComments = z.infer<typeof pullRequestCommentsSchema>;

/** A conversation comment or a review's summary on a pull request, oldest first. */
export const pullRequestConversationEntrySchema = z.object({
  id: z.int(),
  kind: z.enum(["comment", "review"]),
  author: z.string(),
  body: z.string(),
  createdAt: timestamp.nullable(),
  /** Reviews only: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. */
  reviewState: z.string().nullable(),
  url: z.string(),
});
export type PullRequestConversationEntry = z.infer<typeof pullRequestConversationEntrySchema>;

/**
 * `GET /api/pull-requests/detail?url=`: what the My pull requests view shows
 * of one pull request, and how it can be merged.
 */
export const myPullRequestDetailSchema = z.object({
  url: z.url(),
  title: z.string(),
  /** Branch it merges into. */
  base: z.string(),
  /** Branch with the changes. */
  head: z.string(),
  headSha: z.string(),
  draft: z.boolean(),
  reviewDecision: myPullRequestReviewDecisionSchema,
  /** Whether it merges cleanly; null while GitHub is still working it out. */
  mergeable: z.boolean().nullable(),
  /** The merge methods to offer, in GitHub's order; never empty. */
  mergeMethods: mergeMethodSchema.array().min(1),
  checks: z.array(ciCheckSchema),
  /** Why the checks can't be read fully; null when they can. */
  checksHint: z.string().nullable(),
  reviewers: pullRequestReviewerSchema.array(),
  conversation: pullRequestConversationEntrySchema.array(),
  /** Each thread with GitHub's `diff_hunk`: the diff up to the commented line; null when absent. */
  threads: pullRequestThreadSchema.extend({ diffHunk: z.string().nullable() }).array(),
});
export type MyPullRequestDetail = z.infer<typeof myPullRequestDetailSchema>;

/**
 * `POST /api/tasks/:id/pr/refresh`: the head a Review PR task last reviewed,
 * the PR head branch's sha on the remote now, and whether it moved since.
 */
export const pullRequestRefreshSchema = z.object({
  reviewedSha: z.string(),
  headSha: z.string(),
  changed: z.boolean(),
});
export type PullRequestRefresh = z.infer<typeof pullRequestRefreshSchema>;

/** Scratch folder in a task's worktree; ignored by its own `.gitignore`. */
export const SCRATCH_DIR = ".blackwall";

/**
 * Largest image or text artifact served inline; bigger ones are listed but
 * can't be opened. Other files stream as downloads with no cap.
 */
export const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024;

/**
 * How an artifact is served, by extension: `image` inline as a raster image,
 * `text` inline as `text/plain`, and `file` as a download.
 */
export const artifactKindSchema = z.enum(["image", "text", "file"]);
export type ArtifactKind = z.infer<typeof artifactKindSchema>;

/** A file an implementer saved to `.blackwall/artifacts/` in the task's worktree. */
export const taskArtifactSchema = z.object({
  /** Relative to the artifacts folder, `/`-separated. */
  path: z.string(),
  size: z.int().nonnegative(),
  modifiedAt: timestamp,
  kind: artifactKindSchema,
});
export type TaskArtifact = z.infer<typeof taskArtifactSchema>;

/** `GET /api/tasks/:id/worktree`: where the task's worktree is and whether it exists. */
export const taskWorktreeSchema = z.object({
  /** Null before the worktree is created. */
  path: z.string().nullable(),
  exists: z.boolean(),
});
export type TaskWorktree = z.infer<typeof taskWorktreeSchema>;

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

/** Where a confirmed follow-up is created: the repo's blackwall backlog, or a GitHub issue. */
export const followUpDestinationSchema = z.enum(["backlog", "github-issue"]);
export type FollowUpDestination = z.infer<typeof followUpDestinationSchema>;

/**
 * One delivery action as offered at finish, with exactly where it goes and
 * what it sends, so the user confirms the real target rather than a label.
 */
export const deliveryActionSchema = z.discriminatedUnion("kind", [
  /** Push the task branch to `remote` under the same name. Never main. */
  z.object({
    kind: z.literal("push-branch"),
    branch: z.string(),
    remote: z.string(),
    /** Local branch renamed to `branch` before the push (free-text tasks opening a PR). */
    from: z.string().optional(),
  }),
  /** Open a pull request on GitHub/GHE from `head` into `base`. */
  z.object({
    kind: z.literal("open-pr"),
    host: z.string(),
    owner: z.string(),
    repo: z.string(),
    head: z.string(),
    base: z.string(),
    title: z.string(),
    body: z.string(),
  }),
  /** Post `body` as a conversation comment on the pull request at `url`. */
  z.object({ kind: z.literal("pr-comment"), url: z.string(), body: z.string() }),
  /** Post `body` as a comment on Jira issue `key` (`url` when the site is known). No transitions. */
  z.object({
    kind: z.literal("jira-comment"),
    key: z.string(),
    url: z.string().nullable(),
    body: z.string(),
  }),
  /** Post `body` as a comment on the GitHub issue at `url`. */
  z.object({ kind: z.literal("issue-comment"), url: z.string(), body: z.string() }),
  /** Rebase `branch` onto local `into`, then fast-forward `into` to it. Local only. */
  z.object({ kind: z.literal("merge-main"), branch: z.string(), into: z.string() }),
  /**
   * Submit a review on the pull request at `url` with the selected findings as
   * inline comments. The user can submit it as an approval instead.
   */
  z.object({
    kind: z.literal("pr-review"),
    url: z.string(),
    /** The findings offered for posting; the user picks which ones go. */
    findingIds: z.array(id),
  }),
  /**
   * Create the selected follow-up tasks as waiting free-text backlog items in
   * each item's repo, or, where the item's repo has a GitHub/GHE origin with
   * a connection, as issues there. The backlog is local; issues are outbound.
   * The user picks which ones are created, and where.
   */
  z.object({
    kind: z.literal("create-tasks"),
    items: z.array(
      z.object({
        title: z.string(),
        description: z.string(),
        repoId: id,
        repoName: z.string(),
        /** Where the item can be created as a GitHub issue; null when only the backlog is offered. */
        issueTarget: z
          .object({ owner: z.string(), repo: z.string(), connectionId: z.string() })
          .nullable(),
        /** Set when an earlier attempt of this delivery already created the item. */
        created: z
          .object({ destination: followUpDestinationSchema, url: z.string().nullable() })
          .nullable(),
      }),
    ),
  }),
]);
export type DeliveryAction = z.infer<typeof deliveryActionSchema>;

/** The optional squash of the task's commits at finish, before anything is pushed or merged. */
export const deliverySquashSchema = z.object({
  /** Commits that would be squashed into one. */
  commits: z.int().positive(),
  /** Base the commits are counted from (the fork point, or the PR head on the remote). */
  base: z.string(),
  message: z.string(),
});
export type DeliverySquash = z.infer<typeof deliverySquashSchema>;

/**
 * What finishing the task would do. Every action starts ticked in the UI and
 * the squash unticked; only what the user confirms is performed.
 */
export const deliveryPlanSchema = z.object({
  actions: z.array(deliveryActionSchema),
  /** Null when there is nothing to squash (fewer than two commits, or a Review PR task). */
  squash: deliverySquashSchema.nullable(),
  /** Actions already performed for this run; a retry after a failure skips them. */
  completed: z.array(deliveryTargetSchema),
});
export type DeliveryPlan = z.infer<typeof deliveryPlanSchema>;

/**
 * The delivery actions the user confirmed at finish (or, for a Review PR
 * task, at triage). Anything not listed is not performed.
 */
export const deliveryConfirmationSchema = z.object({
  actions: z
    .array(deliveryTargetSchema)
    .refine((a) => new Set(a).size === a.length, "Each action can be confirmed only once")
    .default([]),
  /** Squash the task's commits into one first. */
  squash: z.boolean().default(false),
  /** Review PR tasks: the findings to post as inline review comments. */
  findingIds: z.array(id).default([]),
  /** Indexes into the `create-tasks` items (the task's follow-ups) to create. */
  followUpIndexes: z
    .array(z.int().nonnegative())
    .refine((a) => new Set(a).size === a.length, "Each follow-up can be picked only once")
    .default([]),
  /**
   * Where each picked follow-up goes, by its index; a missing index means the
   * backlog. Picks of items an earlier attempt already created are ignored, so
   * the same confirmation can be sent again after a failure.
   */
  followUpDestinations: z.record(z.string().regex(/^\d+$/), followUpDestinationSchema).default({}),
  /**
   * Review PR tasks: submit the review as an approval instead of a comment.
   * Only with the `pr-review` action.
   */
  approve: z.boolean().default(false),
});
export type DeliveryConfirmation = z.infer<typeof deliveryConfirmationSchema>;
export type DeliveryConfirmationInput = z.input<typeof deliveryConfirmationSchema>;

/** Body for answering the gate a `needs-you` task waits on. */
export const gateResponseInputSchema = z.object({
  /** The gate being answered; must match the task's current gate. */
  gate: gateSchema,
  decision: gateDecisionSchema,
  /** Instructions passed to the next stage, e.g. the requested plan changes. */
  message: z.string().trim().min(1).optional(),
  /**
   * The confirmed delivery actions when approving the finish gate (or a
   * Review PR task's triage). Omitted: nothing leaves the machine.
   */
  delivery: deliveryConfirmationSchema.optional(),
  /**
   * Only when approving the plan of a GitHub issue task: a comment the user
   * confirmed, posted on the issue before the task moves on. Omitted: nothing
   * is posted.
   */
  issueComment: issueCommentInputSchema.optional(),
});
export type GateResponseInput = z.input<typeof gateResponseInputSchema>;

/**
 * `POST /api/tasks/:id/resume` body (optional). `message`: guidance for the
 * agent steps that failed or stopped; refused for a task stopped at a gate.
 */
export const taskResumeInputSchema = z.object({ message: z.string().trim().min(1).optional() });
export type TaskResumeInput = z.infer<typeof taskResumeInputSchema>;

// ---------------------------------------------------------------------------
// Runs, steps and events
// ---------------------------------------------------------------------------

/** One pass of the pipeline for a task. */
export const runSchema = z.object({
  id,
  taskId: id,
  /** 1-based run number within the task. */
  number: z.int().positive(),
  status: stepStatusSchema,
  createdAt: timestamp,
  finishedAt: timestamp.nullable(),
});
export type Run = z.infer<typeof runSchema>;

/**
 * Tokens an agent step used and what it cost, sub-agents included, summed over
 * all its attempts. `costUsd` is null when its CLI reported no cost (Copilot).
 */
export const usageSchema = z.object({
  inputTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
  cacheReadTokens: z.int().nonnegative(),
  cacheWriteTokens: z.int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
});
export type Usage = z.infer<typeof usageSchema>;

/** One agent (or harness) invocation within a run. */
export const stepSchema = z.object({
  id,
  runId: id,
  stage: stageSchema,
  /** Null for harness-run steps such as checks, or when the agent was deleted. */
  agentId: id.nullable(),
  /** CLI the agent ran on; null for harness-run steps. */
  cli: agentCliSchema.nullable(),
  /** Trust level the agent last ran under; null for harness-run steps and older steps. */
  trust: agentTrustLevelSchema.nullable(),
  /** Whether that level was forced below the repo's setting (see {@link effectiveTrust}). */
  trustForced: z.boolean(),
  /**
   * Reasoning effort passed to the CLI when the step last ran; null for the
   * CLI default, harness steps and older steps.
   */
  effort: z.string().nullable(),
  /** Fix round within the stage loop (0 for the first pass). */
  round: z.int().nonnegative(),
  /**
   * Which visit of its stage within the run (0 for the first). A stage is
   * visited again after a gate sends work back or a loop comes round; resuming
   * continues the steps of the latest visit.
   */
  visit: z.int().nonnegative(),
  status: stepStatusSchema,
  /** CLI session id, used for `--resume`. */
  sessionId: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  ...usageSchema.shape,
});
export type Step = z.infer<typeof stepSchema>;

/** A sub-agent a running step started and that has not returned yet. */
export const activeSubagentSchema = z.object({
  /** The id of the tool call that runs it. */
  id: z.string().min(1),
  agentType: z.string().min(1),
  description: z.string().nullable(),
  startedAt: timestamp,
});
export type ActiveSubagent = z.infer<typeof activeSubagentSchema>;

/**
 * A running agent step with the task it works on and its open sub-agents
 * (oldest first), for the active agents view.
 */
export const activeAgentStepSchema = stepSchema.extend({
  taskId: id,
  subagents: activeSubagentSchema.array(),
});
export type ActiveAgentStep = z.infer<typeof activeAgentStepSchema>;

/** When a done task was resolved: the time its delivery run finished, for the stats view. */
export const taskDoneTimeSchema = z.object({ taskId: id, doneAt: timestamp });
export type TaskDoneTime = z.infer<typeof taskDoneTimeSchema>;

/** An agent step's usage with its task and when it started, for the task header and stats view. */
export const stepUsageSchema = usageSchema.extend({ taskId: id, stepId: id, at: timestamp });
export type StepUsage = z.infer<typeof stepUsageSchema>;

/** One entry in a step's append-only event log. */
export const stepEventSchema = z.object({
  stepId: id,
  /** 1-based sequence number within the step. */
  seq: z.int().positive(),
  type: z.string().min(1),
  payload: z.unknown(),
  createdAt: timestamp,
});
export type StepEvent = z.infer<typeof stepEventSchema>;

// ---------------------------------------------------------------------------
// Findings and grill questions
// ---------------------------------------------------------------------------

export const findingSchema = z
  .object({
    id,
    taskId: id,
    runId: id.nullable(),
    stepId: id.nullable(),
    reviewerAgentId: id.nullable(),
    severity: severitySchema,
    tags: z.array(z.string().min(1)),
    /** Repo-relative path; null for findings not tied to a file. */
    file: z.string().nullable(),
    lineStart: z.int().positive().nullable(),
    lineEnd: z.int().positive().nullable(),
    title: name,
    explanation: z.string(),
    suggestedFix: z.string().nullable(),
    status: findingStatusSchema,
    /** The finding this duplicate was merged into; null unless `merged`. */
    mergedIntoId: id.nullable(),
    round: z.int().nonnegative(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .refine((f) => f.lineStart == null || f.lineEnd == null || f.lineEnd >= f.lineStart, {
    path: ["lineEnd"],
    message: "lineEnd must not be before lineStart",
  });
export type Finding = z.infer<typeof findingSchema>;

/**
 * One finding as a code reviewer reports it (the findings output contract).
 * The harness adds ids, task/run/step, reviewer and status when storing it.
 */
export const reviewFindingSchema = z
  .object({
    severity: severitySchema,
    tags: z.array(z.string().min(1)),
    file: z.string().nullable(),
    lineStart: z.int().positive().nullable(),
    lineEnd: z.int().positive().nullable(),
    title: name,
    explanation: z.string(),
    suggestedFix: z.string().nullable(),
  })
  .strict();
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

/** A code reviewer's whole output: its findings, empty when the diff is clean. */
export const reviewOutputSchema = z.object({ findings: z.array(reviewFindingSchema) }).strict();
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

/** JSON Schema of a code reviewer's output, e.g. for Claude's `--json-schema`. */
export function reviewOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(reviewOutputSchema);
}

/** User override on a finding (force fix / force ignore). */
export const findingOverrideInputSchema = z.object({ status: findingOverrideSchema });
export type FindingOverrideInput = z.infer<typeof findingOverrideInputSchema>;

/**
 * The user's comment on one hunk of the branch diff. It becomes a finding on
 * `file`, at the hunk's lines in the new file (null when unknown): force-fixed
 * in a work task, open (to post to the PR) in a review task. In a review task
 * the user picks its severity; it defaults to high when not given.
 */
export const diffCommentInputSchema = z
  .object({
    file: z.string().min(1),
    lineStart: z.int().positive().nullable(),
    lineEnd: z.int().positive().nullable(),
    /** The hunk as unified-diff text, header included. */
    hunk: z.string().min(1),
    body: z.string().trim().min(1),
    /** The finding's severity, chosen by the user in a review task. */
    severity: severitySchema.optional(),
  })
  .refine((c) => c.lineStart == null || c.lineEnd == null || c.lineEnd >= c.lineStart, {
    path: ["lineEnd"],
    message: "lineEnd must not be before lineStart",
  });
export type DiffCommentInput = z.infer<typeof diffCommentInputSchema>;

/** The hunk comments the user sends together from the diff step-through. */
export const diffCommentsInputSchema = z.object({
  comments: z.array(diffCommentInputSchema).min(1),
});
export type DiffCommentsInput = z.infer<typeof diffCommentsInputSchema>;

/** Reply to sent hunk comments: their findings and the task, queued for a fix round at finish or escalation. */
export const diffCommentsResultSchema = z.object({
  findings: findingSchema.array(),
  task: taskSchema,
});
export type DiffCommentsResult = z.infer<typeof diffCommentsResultSchema>;

/** Reply to deleting a review task's finding: its id and those of the duplicates merged into it. */
export const findingDeleteResultSchema = z.object({ deletedIds: id.array() });
export type FindingDeleteResult = z.infer<typeof findingDeleteResultSchema>;

/**
 * Whether a finding is the user's own hunk comment: it has neither a step nor
 * a reviewer. Check-failure findings always carry their step, and reviewer
 * findings carry their agent when created. A step-less reviewer finding whose
 * agent was later deleted (the reference is set to null) matches too.
 */
export function isUserComment(f: Pick<Finding, "stepId" | "reviewerAgentId">): boolean {
  return f.stepId === null && f.reviewerAgentId === null;
}

/** A plan reviewer's question, answered by the planner or, when `needsHuman`, the user. */
export const grillQuestionSchema = z.object({
  id,
  taskId: id,
  runId: id.nullable(),
  stepId: id.nullable(),
  askedByAgentId: id.nullable(),
  question: z.string().min(1),
  /** The planner could not answer from the repo; the user must decide. */
  needsHuman: z.boolean(),
  answer: z.string().nullable(),
  answeredBy: grillAnswererSchema.nullable(),
  createdAt: timestamp,
  answeredAt: timestamp.nullable(),
});
export type GrillQuestion = z.infer<typeof grillQuestionSchema>;

export const grillAnswerInputSchema = z.object({ answer: z.string().trim().min(1) });
export type GrillAnswerInput = z.infer<typeof grillAnswerInputSchema>;

/** Reply to a user's grill answer: the answered question and the task, which moves on once none are open. */
export const grillAnswerResultSchema = z.object({
  question: grillQuestionSchema,
  task: taskSchema,
});
export type GrillAnswerResult = z.infer<typeof grillAnswerResultSchema>;

/**
 * One question as a plan reviewer asks it. `needsHuman`: only the user can
 * decide (a product or scope call), so the planner must not guess.
 */
export const planReviewQuestionSchema = z
  .object({ question: z.string().trim().min(1), needsHuman: z.boolean() })
  .strict();
export type PlanReviewQuestion = z.infer<typeof planReviewQuestionSchema>;

/** A plan reviewer's whole output: its questions, empty when it is satisfied with the plan. */
export const planReviewOutputSchema = z
  .object({ questions: z.array(planReviewQuestionSchema) })
  .strict();
export type PlanReviewOutput = z.infer<typeof planReviewOutputSchema>;

/** JSON Schema of a plan reviewer's output. */
export function planReviewOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(planReviewOutputSchema);
}

/**
 * The planner's reply to a grill round: an answer per numbered question (null
 * when the repository cannot answer it and the user must decide), and the
 * plan revised with those answers.
 */
export const planAnswersOutputSchema = z
  .object({
    answers: z.array(
      z
        .object({
          /** 1-based number of the question in the prompt. */
          question: z.int().positive(),
          answer: z.string().trim().min(1).nullable(),
        })
        .strict(),
    ),
    plan: z.string().trim().min(1),
  })
  .strict();
export type PlanAnswersOutput = z.infer<typeof planAnswersOutputSchema>;

/** JSON Schema of the planner's grill answers. */
export function planAnswersOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(planAnswersOutputSchema);
}

/**
 * An agent's fix-or-ignore decision on each numbered open Medium finding, in
 * autonomous mode, each with a one-sentence reason.
 */
export const findingDecisionsOutputSchema = z
  .object({
    decisions: z.array(
      z
        .object({
          /** 1-based number of the finding in the prompt. */
          finding: z.int().positive(),
          decision: z.enum(["fix", "ignore"]),
          reason: z.string().trim().min(1),
        })
        .strict(),
    ),
  })
  .strict();
export type FindingDecisionsOutput = z.infer<typeof findingDecisionsOutputSchema>;

/** JSON Schema of an agent's decisions on open findings. */
export function findingDecisionsOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(findingDecisionsOutputSchema);
}

/**
 * The summary and squash message of the summarizer's answer. Not strict, so a
 * bad `shortSummary` or `followUps` value never discards them.
 */
export const summaryCoreSchema = z.object({
  summary: z.string().trim().min(1),
  commitMessage: z.string().trim().min(1),
});

/** The short summary of the summarizer's answer, parsed apart from {@link summaryCoreSchema}. */
export const shortSummarySchema = z.object({
  shortSummary: z.string().trim().min(1),
});

/**
 * The summarizer's final answer: the task summary in markdown, a commit
 * message for squashing the task's commits into one, a short outward summary
 * for PR bodies and comments, optional follow-up tasks and optional memories
 * about the repo. The follow-ups and memories are only checked for shape here
 * (the CLI enforces this schema); {@link parseFollowUps} and
 * {@link parseMemories} drop the invalid ones.
 */
export const summaryOutputSchema = summaryCoreSchema
  .extend({
    shortSummary: z.string().trim().min(1),
    followUps: z.array(followUpWireSchema).optional(),
    memories: z.array(memoryWireSchema).optional(),
  })
  .strict();
export type SummaryOutput = z.infer<typeof summaryOutputSchema>;

/** JSON Schema of the summarizer's final answer. */
export function summaryOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(summaryOutputSchema);
}

/**
 * The summarizer's answer when it reads a finished task again to backfill the
 * repo's memories: only the notes, checked for shape; {@link parseMemories}
 * drops the invalid ones.
 */
export const memoryBackfillOutputSchema = z
  .object({ memories: z.array(memoryWireSchema) })
  .strict();
export type MemoryBackfillOutput = z.infer<typeof memoryBackfillOutputSchema>;

/** JSON Schema of the memory backfill's answer. */
export function memoryBackfillOutputJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(memoryBackfillOutputSchema);
}

/**
 * A repo's memory backfill: whether a pass is running, how many finished tasks
 * are still to read (an upper bound, since closed pull requests are skipped
 * without a run), and the counts of the current or last pass.
 */
export const memoryBackfillStatusSchema = z.object({
  running: z.boolean(),
  pending: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  saved: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type MemoryBackfillStatus = z.infer<typeof memoryBackfillStatusSchema>;

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

/**
 * An issue pinned to an exploration: its full details go into every turn.
 * Shaped like the issue task origins, plus the title for the header chip.
 */
export const explorationIssueSchema = z.discriminatedUnion("kind", [
  githubIssueOriginSchema.extend({ title: z.string() }),
  jiraIssueOriginSchema.extend({ title: z.string(), url: z.url() }),
]);
export type ExplorationIssue = z.infer<typeof explorationIssueSchema>;

/**
 * Whether the issue belongs to the repo: for GitHub, the repo's remote has the
 * issue's host, owner and repo (case-insensitive); for Jira, the repo's Jira
 * project is the key's prefix.
 */
export function explorationIssueInRepo(
  issue: ExplorationIssue,
  repo: Pick<Repo, "remoteUrl" | "jiraProject">,
): boolean {
  if (issue.kind === "jira-issue") {
    const project = issue.key.slice(0, issue.key.lastIndexOf("-"));
    return !!repo.jiraProject && repo.jiraProject.toUpperCase() === project.toUpperCase();
  }
  const slug = remoteRepoSlug(repo.remoteUrl);
  if (!slug) return false;
  let host: string;
  try {
    host = new URL(issue.url).hostname;
  } catch {
    return false;
  }
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return same(slug.host, host) && same(slug.owner, issue.owner) && same(slug.repo, issue.repo);
}

/**
 * An action the chat agent proposes; nothing happens until the user applies
 * it. `create-task` adds a free-text backlog item; `message-task` answers a
 * task waiting at a gate; `answer-question` answers one of a task's open grill
 * questions; `stop-task` and `resume-task` stop or resume a task, the latter
 * with optional guidance for the steps that failed or stopped;
 * `update-repo-env` sets or unsets some of any registered repo's variables
 * for one CLI (offered only in the repo chat). In an exploration, `create-task`
 * may name the scope repo it belongs in (`repoId`), other scope repos it reads
 * (`referenceRepoIds`) and mark itself as the attached issue's work
 * (`fromAttachedIssue`); repo and task chats drop all three. A plain union on
 * `kind`, so its JSON Schema is an `anyOf`, which every CLI's structured
 * output accepts.
 */
export const chatActionProposalSchema = z.union([
  z
    .object({
      kind: z.literal("create-task"),
      title: z.string().trim().min(1).max(MAX_TITLE_CHARS),
      description: z.string().trim().min(1),
      /** Explorations only: the scope repo the item goes in; home when absent. */
      repoId: z.string().min(1).optional(),
      /** Explorations only: other scope repos the task may read. */
      referenceRepoIds: z.array(z.string().min(1)).optional(),
      /**
       * Explorations only: the task is the attached issue's work; the server
       * freezes that issue into the stored action.
       */
      fromAttachedIssue: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("message-task"),
      taskId: z.string().min(1),
      message: z.string().trim().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("answer-question"),
      taskId: z.string().min(1),
      questionId: z.string().min(1),
      answer: z.string().trim().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("stop-task"), taskId: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal("resume-task"),
      taskId: z.string().min(1),
      message: z.string().trim().min(1).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal("update-repo-env"), repoId: id, ...repoCliEnvChangeFields })
    .strict()
    .superRefine(refineCliEnvChange),
]);
export type ChatActionProposal = z.infer<typeof chatActionProposalSchema>;
export type ChatActionKind = ChatActionProposal["kind"];

/** The chat agent's structured answer: a markdown reply and the actions it proposes. */
export const chatReplySchema = z
  .object({
    reply: z.string(),
    actions: z.array(chatActionProposalSchema),
  })
  .strict();
export type ChatReply = z.infer<typeof chatReplySchema>;

/** JSON Schema of the chat agent's answer. */
export function chatReplyJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(chatReplySchema);
}

/** A proposed action as stored: a server-generated id, and when the user applied it (ISO), or null. */
export const chatActionSchema = z.intersection(
  chatActionProposalSchema,
  z.object({
    id,
    appliedAt: z.string().nullable(),
    /**
     * create-task in explorations only: the attached issue this task is for,
     * frozen when proposed; applying it uses the issue as origin.
     */
    issue: explorationIssueSchema.optional(),
  }),
);
export type ChatAction = z.infer<typeof chatActionSchema>;

/** `error`: a turn that failed; its text says why. */
export const CHAT_ROLES = ["user", "assistant", "error"] as const;
export const chatRoleSchema = z.enum(CHAT_ROLES);
export type ChatRole = z.infer<typeof chatRoleSchema>;

export const chatMessageSchema = z.object({
  id,
  role: chatRoleSchema,
  text: z.string(),
  /** Actions the assistant proposed; empty for other roles. */
  actions: z.array(chatActionSchema),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/**
 * A chat conversation, stored per repo, per task or per exploration; `busy`,
 * `activity` and `draft` are live only.
 */
export const chatStateSchema = z.object({
  /** The repo's or task's repo; for an exploration, its home repo when loaded. */
  repoId: id,
  /** null: the repo's chat; set: that task's own conversation. */
  taskId: id.nullable(),
  /** Set: an exploration's conversation (`taskId` is then null). */
  explorationId: id.nullable(),
  /** True while the agent answers. */
  busy: z.boolean(),
  /** What the agent is doing right now (e.g. `Grep · useTheme`); null when idle or unknown. */
  activity: z.string().nullable(),
  /**
   * The reply as streamed so far, a preview the validated final reply replaces;
   * null when nothing streams. Live only, never stored.
   */
  draft: z.string().nullable(),
  messages: z.array(chatMessageSchema),
});
export type ChatState = z.infer<typeof chatStateSchema>;

/** The chat message that starts the conversation over. */
export const CHAT_CLEAR_COMMAND = "/clear";

/**
 * `POST /api/repos/:repoId/chat` (the repo's chat) or
 * `POST /api/repos/:repoId/tasks/:taskId/chat` (that task's) body;
 * {@link CHAT_CLEAR_COMMAND} starts over.
 */
export const chatSendInputSchema = z.object({
  text: z.string().trim().min(1),
});
export type ChatSendInput = z.infer<typeof chatSendInputSchema>;

// ---------------------------------------------------------------------------
// Discover: explorations
// ---------------------------------------------------------------------------

/** The title an exploration has until its first message names it. */
export const DEFAULT_EXPLORATION_TITLE = "New exploration";

const explorationTitle = name.max(MAX_TITLE_CHARS);
/** Repo ids in pick order; the first is home. */
const explorationRepoIds = z.array(id).min(1);

/**
 * A Discover conversation about a set of repos, kept for later. `busy` is
 * live (the chat answers); `unread` is set when a reply or error lands and
 * cleared when the user opens it.
 */
export const explorationSchema = z.object({
  id,
  title: explorationTitle,
  repoIds: explorationRepoIds,
  /** The attached issue; null when none. */
  issue: explorationIssueSchema.nullable(),
  busy: z.boolean(),
  unread: z.boolean(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type Exploration = z.infer<typeof explorationSchema>;

/** `POST /api/explorations` body; with `message`, that message is sent as the first. */
export const newExplorationInputSchema = z.object({
  repoIds: explorationRepoIds,
  title: explorationTitle.optional(),
  message: z.string().trim().min(1).optional(),
});
export type NewExplorationInput = z.infer<typeof newExplorationInputSchema>;

/** `PATCH /api/explorations/:id` body. */
export const explorationPatchSchema = z.object({
  title: explorationTitle.optional(),
  repoIds: explorationRepoIds.optional(),
  /** Attach an issue; null detaches it. */
  issue: explorationIssueSchema.nullable().optional(),
});
export type ExplorationPatch = z.infer<typeof explorationPatchSchema>;

/** Whether an agent CLI is installed, detected at startup via `<cli> --version`. */
export const cliStatusSchema = z.object({
  cli: agentCliSchema,
  installed: z.boolean(),
  /** Semver from `--version`, e.g. `2.1.294`; null when not installed or unparseable. */
  version: z.string().nullable(),
  /** Why detection failed (command not found, non-zero exit, …); null when installed. */
  error: z.string().nullable(),
});
export type CliStatus = z.infer<typeof cliStatusSchema>;

// ---------------------------------------------------------------------------
// Data export and import
// ---------------------------------------------------------------------------

/** Version of the export archive layout; an import refuses any other. */
export const DATA_ARCHIVE_FORMAT = 1;

/** `manifest.json` in an export archive, next to the database copy. */
export const dataManifestSchema = z.object({
  format: z.literal(DATA_ARCHIVE_FORMAT),
  app: z.literal("blackwall"),
  /** Informational only: compatibility is decided by the migration level. */
  blackwallVersion: z.string(),
  exportedAt: z.iso.datetime(),
  /** The last applied migration: how many, its journal tag and its `when`. */
  migration: z.object({
    count: z.int().nonnegative(),
    tag: z.string().nullable(),
    when: z.number(),
  }),
  /** False when agent transcripts (messages and tool calls) were left out. */
  includesTranscripts: z.boolean(),
});
export type DataManifest = z.infer<typeof dataManifestSchema>;

/** Tables an import merges, in the order the result counts them. */
export const DATA_IMPORT_TABLES = [
  "connections",
  "agents",
  "tags",
  "repos",
  "tasks",
  "backlogItems",
  "chatMessages",
  "explorations",
  "explorationMessages",
  "runs",
  "steps",
  "stepEvents",
  "findings",
  "grillQuestions",
  "memories",
] as const;
export type DataImportTable = (typeof DATA_IMPORT_TABLES)[number];

/** Rows of one table an import added, and rows it left out (already here or under a skipped parent). */
export const dataImportCountSchema = z.object({
  imported: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
});
export type DataImportCount = z.infer<typeof dataImportCountSchema>;

/** An imported repo and the local repo it maps to; `id`…`remoteUrl` are the local repo's. */
export const importedRepoMatchSchema = z.object({
  id,
  name: z.string(),
  path: z.string(),
  remoteUrl: z.string().nullable(),
  importedId: id,
  importedName: z.string(),
  importedPath: z.string(),
  importedRemoteUrl: z.string().nullable(),
});
export type ImportedRepoMatch = z.infer<typeof importedRepoMatchSchema>;

/**
 * An imported repo the user must decide on: same remote as a local repo but
 * another folder, or the same folder but another remote.
 */
export const repoConflictSchema = importedRepoMatchSchema.extend({
  kind: z.enum(["different-path", "different-remote"]),
});
export type RepoConflict = z.infer<typeof repoConflictSchema>;

/** Merge a conflicting repo into the local one, or leave it and everything under it out. */
export const repoDecisionSchema = z.enum(["merge", "skip"]);
export type RepoDecision = z.infer<typeof repoDecisionSchema>;

/** `POST /api/data/import?repos=…`: the decision per imported repo id. */
export const dataImportDecisionsSchema = z.record(id, repoDecisionSchema);
export type DataImportDecisions = z.infer<typeof dataImportDecisionsSchema>;

/** `POST /api/data/import/preview`: the archive's manifest and the repos that need a decision. */
export const dataImportPreviewSchema = z.object({
  manifest: dataManifestSchema,
  repoConflicts: z.array(repoConflictSchema),
});
export type DataImportPreview = z.infer<typeof dataImportPreviewSchema>;

/** `POST /api/data/import`: what was merged and what still needs the user. */
export const dataImportResultSchema = z.object({
  /** The database as it was before the import. */
  backupPath: z.string(),
  manifest: dataManifestSchema,
  /** Per table: rows added and rows skipped. */
  counts: z.object(
    Object.fromEntries(DATA_IMPORT_TABLES.map((t) => [t, dataImportCountSchema])) as Record<
      DataImportTable,
      typeof dataImportCountSchema
    >,
  ),
  /** Imported repos merged into a local repo with the same remote and folder but another id. */
  matchedRepos: z.array(importedRepoMatchSchema),
  /** Each conflicting repo with the user's decision. */
  repoDecisions: z.array(repoConflictSchema.extend({ decision: repoDecisionSchema })),
  connectionsMissingToken: z.array(connectionViewSchema),
  missingRepos: z.array(z.object({ id, name: z.string(), path: z.string() })),
  tasksMissingWorktree: z.array(z.object({ id, title: z.string(), path: z.string() })),
});
export type DataImportResult = z.infer<typeof dataImportResultSchema>;

// ---------------------------------------------------------------------------
// System info
// ---------------------------------------------------------------------------

/** One table's row count and on-disk size (indexes included). */
export const systemTableStatSchema = z.object({
  name: z.string(),
  rows: z.number().int().nonnegative(),
  /** Bytes from SQLite's `dbstat`; null when this SQLite build lacks it. */
  bytes: z.number().int().nonnegative().nullable(),
});
export type SystemTableStat = z.infer<typeof systemTableStatSchema>;

/** Facts about this install: what it stores on disk and what it runs on. */
export const systemInfoSchema = z.object({
  dataDir: z.string(),
  database: z.object({
    /** Absolute path of the database file, or `:memory:`. */
    path: z.string(),
    fileBytes: z.number().int().nonnegative(),
    walBytes: z.number().int().nonnegative(),
    shmBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    /** Whether per-table sizes were available. */
    dbstat: z.boolean(),
    /** Largest first: by bytes, else by rows. */
    tables: systemTableStatSchema.array(),
    migrations: z.object({
      applied: z.number().int().nonnegative(),
      available: z.number().int().nonnegative(),
      /** Tag of the newest migration shipped, e.g. `0016_repo_default_branch`. */
      latest: z.string().nullable(),
    }),
  }),
  worktrees: z.object({
    /** Task worktrees that exist on disk. */
    count: z.number().int().nonnegative(),
    artifactCount: z.number().int().nonnegative(),
    artifactBytes: z.number().int().nonnegative(),
    /** All worktrees' size; null unless asked for, since it walks `node_modules`. */
    totalBytes: z.number().int().nonnegative().nullable(),
  }),
  runningTasks: z.number().int().nonnegative(),
  runtime: z.object({
    /** blackwall's version from the root `package.json`; null when unreadable. */
    version: z.string().nullable(),
    node: z.string(),
    platform: z.string(),
    arch: z.string(),
    osRelease: z.string(),
    uptimeSeconds: z.number().nonnegative(),
  }),
});
export type SystemInfo = z.infer<typeof systemInfoSchema>;

/** The stats after compacting the database, and how much it shrank. */
export const compactResultSchema = z.object({
  info: systemInfoSchema,
  freedBytes: z.number().int(),
});
export type CompactResult = z.infer<typeof compactResultSchema>;

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** `all` searches every repo (the current one first); `repo` only the current one. */
export const SEARCH_SCOPES = ["all", "repo"] as const;
export const searchScopeSchema = z.enum(SEARCH_SCOPES);
export type SearchScope = z.infer<typeof searchScopeSchema>;

/** `GET /api/search` query: the text, the current repo and the scope. */
export const searchQuerySchema = z.object({
  q: z.string().trim().max(200),
  /** Listed first; the only repo searched under `repo` scope. */
  repoId: z.string().optional(),
  scope: searchScopeSchema.default("all"),
});
export type SearchQuery = z.input<typeof searchQuerySchema>;

/** A matching task, archived ones included. */
export const searchTaskHitSchema = z.object({
  id,
  title: z.string(),
  repoId: id,
  repoName: z.string(),
  status: taskStatusSchema,
  archived: z.boolean(),
  origin: taskOriginSchema,
  /** Excerpt around the match when it is not in the title; null otherwise. */
  snippet: z.string().nullable(),
});
export type SearchTaskHit = z.infer<typeof searchTaskHitSchema>;

/** A matching waiting or paused backlog item; promoted ones show as their task. */
export const searchBacklogHitSchema = z.object({
  id,
  title: z.string(),
  repoId: id,
  repoName: z.string(),
  status: z.enum(["waiting", "paused"]),
  origin: taskOriginSchema,
  /** Excerpt around the match when it is not in the title; null otherwise. */
  snippet: z.string().nullable(),
});
export type SearchBacklogHit = z.infer<typeof searchBacklogHitSchema>;

/** A registered repo whose name matches. */
export const searchRepoHitSchema = z.object({ id, name: z.string(), path: z.string() });
export type SearchRepoHit = z.infer<typeof searchRepoHitSchema>;

/** `GET /api/search` response, grouped and each group capped. */
export const searchResultsSchema = z.object({
  tasks: z.array(searchTaskHitSchema),
  backlogItems: z.array(searchBacklogHitSchema),
  repos: z.array(searchRepoHitSchema),
});
export type SearchResults = z.infer<typeof searchResultsSchema>;

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

/** The rate the browser resamples to and the recognizer reads, in Hz. */
export const VOICE_SAMPLE_RATE = 16000;
/** The longest clip, in seconds; recording stops itself here. */
export const MAX_VOICE_SECONDS = 30;
/** Shorter clips are dropped as accidental taps. */
export const MIN_VOICE_SECONDS = 0.3;
/** The longest transcript a voice command takes. */
export const MAX_VOICE_COMMAND_CHARS = 2000;

/** `GET /api/voice/status`: whether the chosen model can transcribe, and why not. */
export const voiceStatusSchema = z.object({
  available: z.boolean(),
  model: voiceModelIdSchema,
  reason: z.string().nullable(),
  /** Every model whose files are all in place, chosen or not. */
  installed: z.array(voiceModelIdSchema),
});
export type VoiceStatus = z.infer<typeof voiceStatusSchema>;

export const voiceDownloadPhaseSchema = z.enum([
  "idle",
  "downloading",
  "unpacking",
  "done",
  "failed",
]);
export type VoiceDownloadPhase = z.infer<typeof voiceDownloadPhaseSchema>;

/** `GET /api/voice/download`: the server's one speech model download, as every client sees it. */
export const voiceDownloadSchema = z.object({
  /** The model being or last downloaded; null before the first download. */
  model: voiceModelIdSchema.nullable(),
  phase: voiceDownloadPhaseSchema,
  receivedBytes: z.number(),
  /** The archive size from `content-length`; null when the server does not say. */
  totalBytes: z.number().nullable(),
  /** Why the download failed, in phase `failed`. */
  error: z.string().nullable(),
});
export type VoiceDownload = z.infer<typeof voiceDownloadSchema>;

/** `POST /api/voice/download` body: the model to download. */
export const voiceDownloadInputSchema = z.object({ model: voiceModelIdSchema });
export type VoiceDownloadInput = z.infer<typeof voiceDownloadInputSchema>;

/** `POST /api/voice/transcribe` response. */
export const voiceTranscriptSchema = z.object({ text: z.string() });
export type VoiceTranscript = z.infer<typeof voiceTranscriptSchema>;

/**
 * The New task form a voice command opened, held on the server. `revision`
 * goes up with each change of its fields; `submitting` while it is being
 * created, by voice or the form.
 */
export const voiceDraftSchema = z.object({
  id,
  repoId: id,
  title: z.string(),
  description: z.string(),
  revision: z.int(),
  submitting: z.boolean(),
});
export type VoiceDraft = z.infer<typeof voiceDraftSchema>;

/** What a voice submit created: the backlog item, and its task when it started at once. */
export const voiceCreatedSchema = z.object({
  repoId: id,
  itemId: id,
  taskId: id.nullable(),
  title: z.string(),
});
export type VoiceCreated = z.infer<typeof voiceCreatedSchema>;

/**
 * Something a voice command asks the browser to do: navigation, the selected
 * repo and the chat panel live only there. Only the tab that sent the command
 * applies it, each `id` once.
 */
export const voiceUiActionSchema = z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("show-grid") }),
  z.object({ id, kind: z.literal("select-repo"), repoId: id }),
  z.object({ id, kind: z.literal("open-chat") }),
  z.object({ id, kind: z.literal("open-task"), taskId: id }),
]);
export type VoiceUiAction = z.infer<typeof voiceUiActionSchema>;

/** Voice control as every client sees it: the last command, its progress, and the open draft. */
export const voiceStateSchema = z.object({
  /** True while the agent works on a command. */
  busy: z.boolean(),
  /** The repo of the last command. */
  repoId: id.nullable(),
  transcript: z.string().nullable(),
  /** What the agent is doing right now; null when idle or unknown. */
  activity: z.string().nullable(),
  /** The agent's answer to the last command. */
  reply: z.string().nullable(),
  error: z.string().nullable(),
  draft: voiceDraftSchema.nullable(),
  /** Set by the last submit of a draft; cleared by the next command. */
  created: voiceCreatedSchema.nullable(),
  /** The page load that sent the last command; only it applies `actions`. */
  clientId: z.string().nullable(),
  /** UI actions the last command queued, in order; cleared by the next command. */
  actions: z.array(voiceUiActionSchema),
});
export type VoiceState = z.infer<typeof voiceStateSchema>;

/** `POST /api/voice/commands` body: a transcript to act on in a repo. */
export const voiceCommandInputSchema = z.object({
  repoId: z.string().min(1),
  text: z.string().trim().min(1).max(MAX_VOICE_COMMAND_CHARS),
  /** The sending page load, so only it applies the command's UI actions. */
  clientId: z.string().min(1).max(100).optional(),
  /** The task open in the sending tab, which task tools act on. */
  taskId: z.string().min(1).optional(),
  /** The sending tab is in Discover. */
  discover: z.boolean().optional(),
  /** The exploration open in the sending tab's Discover. */
  explorationId: z.string().min(1).optional(),
});
export type VoiceCommandInput = z.infer<typeof voiceCommandInputSchema>;
