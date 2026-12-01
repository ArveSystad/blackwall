import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  AGENT_CLIS,
  AGENT_TRUST_LEVELS,
  BACKLOG_STATUSES,
  CHAT_ROLES,
  CONNECTION_KINDS,
  FINDING_STATUSES,
  GATES,
  GRILL_ANSWERERS,
  MEMORY_KINDS,
  ORIGIN_KINDS,
  PR_BRANCH_STATES,
  PR_MODES,
  STAGES,
  STEP_STATUSES,
  SEVERITIES,
  TASK_STATUSES,
  TRIAGE_MODES,
  type AgentClis,
  type AgentEfforts,
  type AgentModels,
  type AgentPermissionOverrides,
  type ChatAction,
  type CliEnv,
  type DeliveryTarget,
  type ExplorationIssue,
  type FollowUp,
  type RoleAgents,
  type Stage,
  type Subtask,
  type TaskCi,
  type TaskOrigin,
} from "@blackwall/shared";

/** Milliseconds since epoch, surfaced as `Date`. */
const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });
const createdAt = () =>
  timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date());
const updatedAt = () =>
  timestamp("updated_at")
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date());
const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

/** Key/value app settings (role defaults, concurrency cap, …); values are JSON. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
  updatedAt: updatedAt(),
});

/** GitHub/GHE hosts and Jira Cloud sites. Secrets live in the OS keychain, never here. */
export const connections = sqliteTable("connections", {
  id: id(),
  name: text("name").notNull().unique(),
  kind: text("kind", { enum: CONNECTION_KINDS }).notNull(),
  baseUrl: text("base_url").notNull(),
  /** Non-secret auth metadata, e.g. the Jira account email. */
  authMeta: text("auth_meta", { mode: "json" })
    .$type<Record<string, string>>()
    .notNull()
    .default(sql`'{}'`),
  /** Whether a token is stored in the keychain for this connection. */
  tokenSet: integer("token_set", { mode: "boolean" }).notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const repos = sqliteTable(
  "repos",
  {
    id: id(),
    path: text("path").notNull().unique(),
    name: text("name").notNull(),
    remoteUrl: text("remote_url"),
    /** `remoteKey(remoteUrl)`: the remote as `host/path`, matching repos across machines. */
    remoteKey: text("remote_key"),
    connectionId: text("connection_id").references(() => connections.id, { onDelete: "set null" }),
    checkCommands: text("check_commands", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Dependency install commands run in each task worktree; empty = no setup. */
    setupCommands: text("setup_commands", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Commands Run project starts side by side in the repo's folder; empty = disabled. */
    runCommands: text("run_commands", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    defaultCli: text("default_cli", { enum: AGENT_CLIS }).notNull().default("claude"),
    /** Environment variables per CLI for this repo's agents; plain text. */
    cliEnv: text("cli_env", { mode: "json" })
      .$type<CliEnv>()
      .notNull()
      .default(sql`'{}'`),
    defaultOrigin: text("default_origin", { enum: ORIGIN_KINDS }).notNull().default("jira-issue"),
    maxBacklogTasks: integer("max_backlog_tasks"),
    /** Branch new tasks fork from, free-text tasks merge into and PRs target. */
    defaultBranch: text("default_branch").notNull().default("main"),
    /** Listed first, with a star. */
    favorite: integer("favorite", { mode: "boolean" }).notNull().default(false),
    /** Manual order among repos in the same favourite group. */
    position: integer("position").notNull().default(0),
    /** Watch CI on GitHub/GHE remotes after a task pushes its branch. */
    watchCi: integer("watch_ci", { mode: "boolean" }).notNull().default(true),
    /** Whether the New task form starts with "Work in the repo folder" ticked. */
    defaultInRepo: integer("default_in_repo", { mode: "boolean" }).notNull().default(false),
    /** Jira project key whose open issues the Backlog lists; null = none. */
    jiraProject: text("jira_project"),
    /** Other registered repos whose files read-only agents and the chat may read. */
    referenceRepoIds: text("reference_repo_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** What the repo's agents may load and do; see AGENT_TRUST_LEVELS. */
    agentTrust: text("agent_trust", { enum: AGENT_TRUST_LEVELS }).notNull().default("locked"),
    /** Trusted repos only: load the repo's project MCP server config. */
    trustProjectMcp: integer("trust_project_mcp", { mode: "boolean" }).notNull().default(false),
    /** Trusted repos only: run the repo's project hooks. */
    trustProjectHooks: integer("trust_project_hooks", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("repos_remote_key_idx").on(t.remoteKey)],
);

/** Agent library entries. */
export const agents = sqliteTable("agents", {
  id: id(),
  name: text("name").notNull().unique(),
  /** Model id per CLI; a CLI without one uses its own default. */
  models: text("models", { mode: "json" })
    .$type<AgentModels>()
    .notNull()
    .default(sql`'{}'`),
  /** Reasoning effort per CLI; a CLI without one runs at its own default. */
  efforts: text("efforts", { mode: "json" })
    .$type<AgentEfforts>()
    .notNull()
    .default(sql`'{}'`),
  prompt: text("prompt").notNull().default(""),
  eligibleStages: text("eligible_stages", { mode: "json" })
    .$type<Stage[]>()
    .notNull()
    .default(sql`'[]'`),
  permissionOverrides: text("permission_overrides", { mode: "json" })
    .$type<AgentPermissionOverrides>()
    .notNull()
    .default(sql`'{}'`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Finding tags injected into reviewer prompts; `position` is the display order. */
export const tags = sqliteTable("tags", {
  name: text("name").primaryKey(),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
});

export const tasks = sqliteTable(
  "tasks",
  {
    id: id(),
    title: text("title").notNull(),
    /** Jira issue, GitHub PR or free text; discriminated on `kind`. */
    origin: text("origin", { mode: "json" }).$type<TaskOrigin>().notNull(),
    /** PR tasks only. */
    mode: text("mode", { enum: PR_MODES }),
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "restrict" }),
    branch: text("branch"),
    /** PR tasks: the pull request's base branch when the worktree was created; the fork point for its diffs. */
    baseBranch: text("base_branch"),
    /** PR tasks: the task's own local branch checked out in its worktree, tracking `branch` on origin; null when the worktree is on `branch` itself (other tasks, older PR tasks). */
    localBranch: text("local_branch"),
    worktreePath: text("worktree_path"),
    /** Set when archiving removed (or partly removed) the worktree; its head is kept at refs/blackwall/archived/<id>. */
    worktreeRemovedAt: timestamp("worktree_removed_at"),
    /** Works in the repo's own folder on its branch instead of a separate worktree. */
    inRepo: integer("in_repo", { mode: "boolean" }).notNull().default(false),
    /** Runs even while another task on the same branch or pull request runs; chosen when the task is started. */
    parallel: integer("parallel", { mode: "boolean" }).notNull().default(false),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("queued"),
    /** Current pipeline stage; null before the first step starts. */
    stage: text("stage", { enum: STAGES }),
    /** What the task waits on while `needs-you`. */
    gate: text("gate", { enum: GATES }),
    /** Why the task failed. */
    error: text("error"),
    triageMode: text("triage_mode", { enum: TRIAGE_MODES }).notNull().default("intervene"),
    agents: text("agents", { mode: "json" })
      .$type<RoleAgents>()
      .notNull()
      .default(sql`'{}'`),
    /** The repo's default CLI when the task was created. */
    cli: text("cli", { enum: AGENT_CLIS }).notNull().default("claude"),
    /** Agents run on another CLI than `cli`. */
    agentClis: text("agent_clis", { mode: "json" })
      .$type<AgentClis>()
      .notNull()
      .default(sql`'{}'`),
    /** The repo's reference repos when the task was created, or the form's choice. */
    referenceRepoIds: text("reference_repo_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    deliveryTargets: text("delivery_targets", { mode: "json" })
      .$type<DeliveryTarget[]>()
      .notNull()
      .default(sql`'[]'`),
    /** True while delivery runs at finish. */
    delivering: integer("delivering", { mode: "boolean" }).notNull().default(false),
    freeText: text("free_text").notNull().default(""),
    plan: text("plan"),
    /** The summarizer's final summary; null until Summarize. */
    summary: text("summary"),
    /** Brief, outward summary for PR bodies and comments at finish; null until Summarize. */
    shortSummary: text("short_summary"),
    /** Commit message for the optional squash at finish. */
    squashMessage: text("squash_message"),
    /** Follow-up tasks the summarizer proposed, offered at finish. */
    followUps: text("follow_ups", { mode: "json" })
      .$type<FollowUp[]>()
      .notNull()
      .default(sql`'[]'`),
    /** The task this one was split from at plan approval; null when it is not a subtask. */
    parentTaskId: text("parent_task_id").references((): AnySQLiteColumn => tasks.id, {
      onDelete: "set null",
    }),
    /** The subtasks the planner split the plan into; started when the plan is approved. */
    subtasks: text("subtasks", { mode: "json" })
      .$type<Subtask[]>()
      .notNull()
      .default(sql`'[]'`),
    /** When the user archived the done task; null while it is listed. */
    archivedAt: timestamp("archived_at"),
    /** CI on the commit the task last pushed; null when it was never watched. */
    ci: text("ci", { mode: "json" }).$type<TaskCi>(),
    /** PR tasks: whether the PR's head branch is ours to write to; null for other origins. */
    prBranch: text("pr_branch", { enum: PR_BRANCH_STATES }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tasks_repo_idx").on(t.repoId),
    index("tasks_branch_idx").on(t.repoId, t.branch),
    index("tasks_parent_idx").on(t.parentTaskId),
  ],
);

/** Per-repo backlog: work parked until it is promoted to a task. */
export const backlogItems = sqliteTable(
  "backlog_items",
  {
    id: id(),
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    origin: text("origin", { mode: "json" }).$type<TaskOrigin>().notNull(),
    /** PR origins only. */
    mode: text("mode", { enum: PR_MODES }),
    freeText: text("free_text").notNull().default(""),
    agents: text("agents", { mode: "json" })
      .$type<RoleAgents>()
      .notNull()
      .default(sql`'{}'`),
    /** Agents to run on another CLI than the repo's default. */
    agentClis: text("agent_clis", { mode: "json" })
      .$type<AgentClis>()
      .notNull()
      .default(sql`'{}'`),
    /** Reference repos once promoted; null follows the repo's until then. */
    referenceRepoIds: text("reference_repo_ids", { mode: "json" }).$type<string[] | null>(),
    triageMode: text("triage_mode", { enum: TRIAGE_MODES }).notNull().default("intervene"),
    /** The task it becomes works in the repo's own folder; copied at promotion. */
    inRepo: integer("in_repo", { mode: "boolean" }).notNull().default(false),
    /** Manual order in the repo's backlog. */
    position: integer("position").notNull().default(0),
    /** Backlog item ids that must be done first. */
    dependsOn: text("depends_on", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    status: text("status", { enum: BACKLOG_STATUSES }).notNull().default("waiting"),
    /** Set when promoted. */
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /** The task that proposed it as a follow-up. */
    sourceTaskId: text("source_task_id").references(() => tasks.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("backlog_items_repo_status_idx").on(t.repoId, t.status)],
);

/** Per-repo chat, or per-task when `taskId` is set; oldest first. */
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: id(),
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    /** The task this conversation is about; null for the repo's chat. */
    taskId: text("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    role: text("role", { enum: CHAT_ROLES }).notNull(),
    text: text("text").notNull().default(""),
    /** Proposed actions as clients see them, including `appliedAt`. */
    actions: text("actions", { mode: "json" })
      .$type<ChatAction[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Assistant turns: the CLI session the turn ended on, used for `--resume`. */
    sessionId: text("session_id"),
    /** The CLI that session belongs to. */
    cli: text("cli", { enum: AGENT_CLIS }),
    createdAt: createdAt(),
  },
  (t) => [index("chat_messages_repo_idx").on(t.repoId, t.taskId, t.createdAt)],
);

/** A Discover conversation across a set of repos; the first repo is home. */
export const explorations = sqliteTable("explorations", {
  id: id(),
  title: text("title").notNull(),
  /** Repo ids in scope, in pick order; the first is home. */
  repoIds: text("repo_ids", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  /** The issue pinned to it, whose full details go into every turn; null: none. */
  issue: text("issue", { mode: "json" }).$type<ExplorationIssue | null>(),
  /** A reply (or error) finished that the user has not looked at yet. */
  unread: integer("unread", { mode: "boolean" }).notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** An exploration's conversation; oldest first. */
export const explorationMessages = sqliteTable(
  "exploration_messages",
  {
    id: id(),
    explorationId: text("exploration_id")
      .notNull()
      .references(() => explorations.id, { onDelete: "cascade" }),
    role: text("role", { enum: CHAT_ROLES }).notNull(),
    text: text("text").notNull().default(""),
    /** Proposed actions as clients see them, including `appliedAt`. */
    actions: text("actions", { mode: "json" })
      .$type<ChatAction[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Assistant turns: the CLI session the turn ended on, used for `--resume`. */
    sessionId: text("session_id"),
    /** The CLI that session belongs to. */
    cli: text("cli", { enum: AGENT_CLIS }),
    createdAt: createdAt(),
  },
  (t) => [index("exploration_messages_exploration_idx").on(t.explorationId, t.createdAt)],
);

export const runs = sqliteTable(
  "runs",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** 1-based run number within the task. */
    number: integer("number").notNull(),
    status: text("status", { enum: STEP_STATUSES }).notNull().default("pending"),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [uniqueIndex("runs_task_number_idx").on(t.taskId, t.number)],
);

export const steps = sqliteTable(
  "steps",
  {
    id: id(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    stage: text("stage", { enum: STAGES }).notNull(),
    agentId: text("agent_id").references(() => agents.id, { onDelete: "set null" }),
    /** CLI the agent ran on; null for harness steps. */
    cli: text("cli", { enum: AGENT_CLIS }),
    /** Trust level the agent ran under; null for harness steps. */
    trust: text("trust", { enum: AGENT_TRUST_LEVELS }),
    /** The step ran under a forced trust level rather than the repo's. */
    trustForced: integer("trust_forced", { mode: "boolean" }).notNull().default(false),
    /**
     * Reasoning effort passed to the CLI when the step last ran; null for the
     * CLI default, harness steps and older steps.
     */
    effort: text("effort"),
    /** Fix round within the stage loop (0 for the first pass). */
    round: integer("round").notNull().default(0),
    /** Visit of the stage within the run (0 for the first). */
    visit: integer("visit").notNull().default(0),
    status: text("status", { enum: STEP_STATUSES }).notNull().default("pending"),
    /** CLI session id, used for `--resume`. */
    sessionId: text("session_id"),
    error: text("error"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    /** Tokens used over all attempts, sub-agents included. */
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    /** Cost in USD; null when the CLI reported none. */
    costUsd: real("cost_usd"),
  },
  (t) => [index("steps_run_idx").on(t.runId), index("steps_status_idx").on(t.status)],
);

/** Append-only streamed event log for a step. */
export const stepEvents = sqliteTable(
  "step_events",
  {
    stepId: text("step_id")
      .notNull()
      .references(() => steps.id, { onDelete: "cascade" }),
    /** 1-based sequence number within the step. */
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.stepId, t.seq] })],
);

export const findings = sqliteTable(
  "findings",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => runs.id, { onDelete: "cascade" }),
    stepId: text("step_id").references(() => steps.id, { onDelete: "set null" }),
    reviewerAgentId: text("reviewer_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    severity: text("severity", { enum: SEVERITIES }).notNull(),
    tags: text("tags", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    file: text("file"),
    lineStart: integer("line_start"),
    lineEnd: integer("line_end"),
    title: text("title").notNull(),
    explanation: text("explanation").notNull(),
    suggestedFix: text("suggested_fix"),
    status: text("status", { enum: FINDING_STATUSES }).notNull().default("open"),
    mergedIntoId: text("merged_into_id").references((): AnySQLiteColumn => findings.id, {
      onDelete: "set null",
    }),
    round: integer("round").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("findings_task_idx").on(t.taskId)],
);

export const grillQuestions = sqliteTable(
  "grill_questions",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => runs.id, { onDelete: "cascade" }),
    stepId: text("step_id").references(() => steps.id, { onDelete: "set null" }),
    askedByAgentId: text("asked_by_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    question: text("question").notNull(),
    /** The planner could not answer from the repo; the user must decide. */
    needsHuman: integer("needs_human", { mode: "boolean" }).notNull().default(false),
    answer: text("answer"),
    answeredBy: text("answered_by", { enum: GRILL_ANSWERERS }),
    createdAt: createdAt(),
    answeredAt: timestamp("answered_at"),
  },
  (t) => [index("grill_questions_task_idx").on(t.taskId)],
);

/**
 * Per-repo memory vault: lasting facts the summarizer saved, shown to later
 * tasks and chats in the repo. Notes from reviews of someone else's pull
 * request are held (`awaitingMerge`) and never shown until the PR merges into
 * the repo's default branch. The `memories_fts` FTS5 index (created in the
 * migration, kept in sync by triggers) searches `text` and `files`.
 */
export const memories = sqliteTable(
  "memories",
  {
    id: id(),
    repoId: text("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    /** The task that saved it. */
    sourceTaskId: text("source_task_id").references(() => tasks.id, { onDelete: "set null" }),
    kind: text("kind", { enum: MEMORY_KINDS }).notNull(),
    text: text("text").notNull(),
    /** Repo-relative paths it is about; null when none. */
    files: text("files", { mode: "json" }).$type<string[] | null>(),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    /** Held until the reviewed pull request merges into the repo's default branch. */
    awaitingMerge: integer("awaiting_merge", { mode: "boolean" }).notNull().default(false),
    /** When the user last edited it; edited notes are never replaced. */
    editedAt: timestamp("edited_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("memories_repo_idx").on(t.repoId, t.awaitingMerge, t.pinned)],
);

// Row types for inserts. Reads are typed with the domain types from @blackwall/shared,
// so the compiler checks that every table matches its shared schema.
export type NewConnection = typeof connections.$inferInsert;
export type NewRepo = typeof repos.$inferInsert;
export type NewAgent = typeof agents.$inferInsert;
export type NewTask = typeof tasks.$inferInsert;
export type NewBacklogItem = typeof backlogItems.$inferInsert;
export type NewChatMessage = typeof chatMessages.$inferInsert;
export type NewExploration = typeof explorations.$inferInsert;
export type NewExplorationMessage = typeof explorationMessages.$inferInsert;
export type NewRun = typeof runs.$inferInsert;
export type NewStep = typeof steps.$inferInsert;
export type NewFinding = typeof findings.$inferInsert;
export type NewGrillQuestion = typeof grillQuestions.$inferInsert;
export type NewMemory = typeof memories.$inferInsert;
