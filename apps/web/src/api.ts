import {
  assignedIssuesSchema,
  roleAgentsSchema,
  JIRA_EMAIL_META,
  MISSING_CREDENTIAL_STATUS,
  STALE_REPO_STATUS,
  WS_PATH,
  activeAgentStepSchema,
  agentSchema,
  backlogItemSchema,
  backlogItemViewSchema,
  branchDiffSchema,
  chatStateSchema,
  explorationSchema,
  cliCheckResultSchema,
  cliStatusSchema,
  compactResultSchema,
  connectionTestResultSchema,
  connectionViewSchema,
  dataImportPreviewSchema,
  dataImportResultSchema,
  deliveryPlanSchema,
  diffCommentsResultSchema,
  findingDeleteResultSchema,
  findingSchema,
  generalSettingsSchema,
  grillAnswerResultSchema,
  grillQuestionSchema,
  healthResponseSchema,
  missingCredentialSchema,
  issueLookupSchema,
  memoryBackfillStatusSchema,
  memorySchema,
  pullRequestCommentsSchema,
  pullRequestRefreshSchema,
  pullRequestLookupSchema,
  pullRequestStackLookupSchema,
  quotaStateSchema,
  repoBacklogRunnerSchema,
  repoIssuesSchema,
  repoJiraIssuesSchema,
  repoMemoriesSchema,
  reviewRequestsSchema,
  myPullRequestsSchema,
  myPullRequestDetailSchema,
  mergePullRequestResultSchema,
  repoRelocateResultSchema,
  repoRenameResultSchema,
  repoScanResultSchema,
  repoSchema,
  repoCommitResultSchema,
  repoFileSchema,
  repoSyncSchema,
  repoTreeSchema,
  repoViewSchema,
  runSchema,
  searchResultsSchema,
  staleRepoSchema,
  stepEventSchema,
  stepSchema,
  systemInfoSchema,
  tagListInputSchema,
  taskArtifactSchema,
  taskWorktreeSchema,
  taskDiffSchema,
  taskDoneTimeSchema,
  stepUsageSchema,
  taskSchema,
  voiceDownloadSchema,
  projectRunOutputSchema,
  projectRunSchema,
  voiceStateSchema,
  voiceStatusSchema,
  voiceTranscriptSchema,
  type ActiveAgentStep,
  type AssignedIssues,
  type Agent,
  type AgentInput,
  type AgentUpdate,
  type CliCheckInput,
  type CliCheckResult,
  type BacklogItem,
  type BacklogItemView,
  type BranchDiff,
  type PullRequestComments,
  type PullRequestRefresh,
  type ChatActionProposal,
  type ChatState,
  type Exploration,
  type ExplorationPatch,
  type NewExplorationInput,
  type CliStatus,
  type CompactResult,
  type ConnectionInput,
  type ConnectionTestResult,
  type RepoCommitInput,
  type RepoCommitResult,
  type RepoFile,
  type RepoSync,
  type RepoTree,
  type ConnectionView,
  type DataImportDecisions,
  type DataImportPreview,
  type DataImportResult,
  type DeliveryPlan,
  type DiffCommentInput,
  type DiffCommentsResult,
  type FindingDeleteResult,
  type Finding,
  type FindingOverride,
  type GateResponseInput,
  type GeneralSettings,
  type GeneralSettingsUpdate,
  type GrillAnswerResult,
  type GrillQuestion,
  type HealthResponse,
  type SystemInfo,
  type Memory,
  type MemoryBackfillStatus,
  type MemoryInput,
  type MemoryUpdate,
  type MissingCredential,
  type NewBacklogItemInput,
  type NewTaskInput,
  type IssueLookup,
  type PullRequestLookup,
  type PullRequestStackLookup,
  type QuotaState,
  type RepoBacklogRunner,
  type RepoBacklogRunnerUpdate,
  type RepoIssues,
  type RepoJiraIssues,
  type RepoMemories,
  type ResolveConnectionInput,
  type Repo,
  type RepoCliEnvChange,
  type RepoInput,
  type RepoRenameResult,
  type RepoScanInput,
  type RepoScanResult,
  type RepoUpdate,
  type RepoView,
  type ReviewRequests,
  type MyPullRequests,
  type MyPullRequestDetail,
  type MergePullRequestInput,
  type MergePullRequestResult,
  type RoleAgents,
  type Run,
  type SearchResults,
  type SearchScope,
  type StaleRepo,
  type Step,
  type StepEvent,
  type Task,
  type TaskArtifact,
  type TaskDiff,
  type TaskDoneTime,
  type StepUsage,
  type TaskWorktree,
  type UpdateBacklogItemInput,
  type VoiceDownload,
  type ProjectRun,
  type ProjectRunOutput,
  type VoiceModelId,
  type VoiceState,
  type VoiceStatus,
} from "@blackwall/shared";
import { VOICE_CLIENT_ID } from "./voice";

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch("/api/health", signal ? { signal } : {});
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return healthResponseSchema.parse(await res.json());
}

/** A failed API call. `message` is the server's error text, safe to show. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The action needs a connection or token that is not configured (see `MissingTokenModal`). */
export class MissingCredentialError extends ApiError {
  constructor(readonly missing: MissingCredential) {
    super(MISSING_CREDENTIAL_STATUS, missing.message);
    this.name = "MissingCredentialError";
  }
}

/** The action used a repo whose folder is gone; `message` is the warning to show. */
export class StaleRepoError extends ApiError {
  constructor(readonly stale: StaleRepo) {
    super(STALE_REPO_STATUS, stale.message);
    this.name = "StaleRepoError";
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  const body: unknown = await res.json().catch(() => undefined);
  if (res.status === MISSING_CREDENTIAL_STATUS) {
    const missing = missingCredentialSchema.safeParse(body);
    if (missing.success) return new MissingCredentialError(missing.data);
  }
  if (res.status === STALE_REPO_STATUS) {
    const stale = staleRepoSchema.safeParse(body);
    if (stale.success) return new StaleRepoError(stale.data);
  }
  const message =
    body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error
      : `Request failed (${res.status})`;
  return new ApiError(res.status, message);
}

interface RequestInit {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is, as `application/octet-stream`, instead of a JSON body. */
  raw?: ArrayBuffer;
}

async function send(path: string, init: RequestInit): Promise<Response> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    ...(init.raw !== undefined
      ? { headers: { "content-type": "application/octet-stream" }, body: init.raw }
      : init.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }),
  });
  if (!res.ok) throw await errorFrom(res);
  return res;
}

async function request<T>(
  path: string,
  schema: { parse(value: unknown): T },
  init: RequestInit = {},
): Promise<T> {
  return schema.parse(await (await send(path, init)).json());
}

/** A request answered with 204 No Content. */
async function requestEmpty(path: string, init: RequestInit): Promise<void> {
  await send(path, init);
}

const at = (base: string, id: string) => `${base}/${encodeURIComponent(id)}`;

export function listTasks(): Promise<Task[]> {
  return request("/api/tasks", taskSchema.array());
}

export function getTask(id: string): Promise<Task> {
  return request(`/api/tasks/${encodeURIComponent(id)}`, taskSchema);
}

/** Tasks, backlog items and repos matching `q`; `repoId` is listed first (or alone under `repo` scope). */
export function searchAll({
  q,
  repoId,
  scope,
}: {
  q: string;
  repoId: string | null;
  scope: SearchScope;
}): Promise<SearchResults> {
  const params = new URLSearchParams({ q, scope, ...(repoId === null ? {} : { repoId }) });
  return request(`/api/search?${params}`, searchResultsSchema);
}

/** Creates and queues a task right away, outside the backlog. */
export function createTask(input: NewTaskInput): Promise<Task> {
  return request("/api/tasks", taskSchema, { method: "POST", body: input });
}

/** Resolves a pasted PR link to a task origin and the registered repo it belongs to. */
export function lookupPullRequest(url: string): Promise<PullRequestLookup> {
  return request("/api/pull-requests/lookup", pullRequestLookupSchema, {
    method: "POST",
    body: { url },
  });
}

/** The open PRs of a PR's stack, bottom first; empty when it is not stacked or GitHub fails. */
export function lookupPullRequestStack(url: string): Promise<PullRequestStackLookup> {
  return request("/api/pull-requests/stack", pullRequestStackLookupSchema, {
    method: "POST",
    body: { url },
  });
}

/** Open PRs waiting on the user's review on every GitHub host, and the hosts that failed. */
export function listReviewRequests(): Promise<ReviewRequests> {
  return request("/api/pull-requests/review-requests", reviewRequestsSchema);
}

/** Open PRs the user wrote on every GitHub host, and the hosts that failed. */
export function listMyPullRequests(): Promise<MyPullRequests> {
  return request("/api/pull-requests/mine", myPullRequestsSchema);
}

/** One of the user's PRs: status, checks, conversation, review threads and merge methods. */
export function getMyPullRequest(url: string): Promise<MyPullRequestDetail> {
  const params = new URLSearchParams({ url });
  return request(`/api/pull-requests/detail?${params}`, myPullRequestDetailSchema);
}

/** Merges a PR on GitHub if its head is still `sha`, finishing the blackwall tasks behind it. */
export function mergePullRequest(input: MergePullRequestInput): Promise<MergePullRequestResult> {
  return request("/api/pull-requests/merge", mergePullRequestResultSchema, {
    method: "POST",
    body: input,
  });
}

/** Open issues assigned to the user on every GitHub host, and the hosts that failed. */
export function listAssignedIssues(): Promise<AssignedIssues> {
  return request("/api/issues/assigned", assignedIssuesSchema);
}

/** The repo's open GitHub issues, whoever they are assigned to, and the host when it failed. */
export function listRepoIssues(repoId: string): Promise<RepoIssues> {
  return request(at("/api/issues/repo", repoId), repoIssuesSchema);
}

/** The open issues of the repo's Jira project, unassigned or assigned to the user, and the site when it failed. */
export function listRepoJiraIssues(repoId: string): Promise<RepoJiraIssues> {
  return request(at("/api/issues/jira", repoId), repoJiraIssuesSchema);
}

export function lookupIssue(url: string): Promise<IssueLookup> {
  return request("/api/issues/lookup", issueLookupSchema, { method: "POST", body: { url } });
}

const taskPath = (id: string) => at("/api/tasks", id);

export function listQuestions(taskId: string): Promise<GrillQuestion[]> {
  return request(`${taskPath(taskId)}/questions`, grillQuestionSchema.array());
}

export function answerQuestion(
  taskId: string,
  questionId: string,
  answer: string,
): Promise<GrillAnswerResult> {
  return request(
    `${taskPath(taskId)}/questions/${encodeURIComponent(questionId)}/answer`,
    grillAnswerResultSchema,
    { method: "POST", body: { answer } },
  );
}

export function listFindings(taskId: string): Promise<Finding[]> {
  return request(`${taskPath(taskId)}/findings`, findingSchema.array());
}

export function overrideFinding(
  taskId: string,
  findingId: string,
  status: FindingOverride,
): Promise<Finding> {
  return request(`${taskPath(taskId)}/findings/${encodeURIComponent(findingId)}`, findingSchema, {
    method: "POST",
    body: { status },
  });
}

/** Deletes a review task's finding, with the duplicates merged into it, at triage. */
export function deleteFinding(taskId: string, findingId: string): Promise<FindingDeleteResult> {
  return request(
    `${taskPath(taskId)}/findings/${encodeURIComponent(findingId)}`,
    findingDeleteResultSchema,
    { method: "DELETE" },
  );
}

/**
 * Sends the user's hunk comments as findings: force-fixed in a work task,
 * where at the finish or escalation gate they start a fix round straight
 * away, and open in a review task, to post to the PR.
 */
export function commentOnDiff(
  taskId: string,
  comments: DiffCommentInput[],
): Promise<DiffCommentsResult> {
  return request(`${taskPath(taskId)}/comments`, diffCommentsResultSchema, {
    method: "POST",
    body: { comments },
  });
}

/** Answers the gate a needs-you task waits on (approve plan, triage, finish, …). */
export function respondToGate(taskId: string, input: GateResponseInput): Promise<Task> {
  return request(`${taskPath(taskId)}/gate`, taskSchema, { method: "POST", body: input });
}

/**
 * Re-queues an interrupted or failed task; `message` is guidance for the
 * steps that failed or stopped.
 */
export function resumeTask(taskId: string, message?: string): Promise<Task> {
  return request(`${taskPath(taskId)}/resume`, taskSchema, {
    method: "POST",
    ...(message ? { body: { message } } : {}),
  });
}

/** Archives a done task: it leaves the Inbox and the backlog lists. */
export function archiveTask(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/archive`, taskSchema, { method: "POST" });
}

/** Lists an archived task again. */
export function unarchiveTask(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/unarchive`, taskSchema, { method: "POST" });
}

/**
 * Fix CI: queues a fix round for a done task whose CI failed, with the failing
 * logs as findings; it stops at Finish so the push is confirmed again.
 */
export function fixCi(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/ci/fix`, taskSchema, { method: "POST" });
}

/**
 * Fetch comments and fix: queues a fix round for a done task whose delivery
 * opened a pull request, with the PR's new review comments as findings; it
 * stops at Finish so the push is confirmed again.
 */
export function fixPrComments(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/pr-comments/fix`, taskSchema, { method: "POST" });
}

/**
 * Refresh: fetches a done Review PR task's head branch and reports whether it
 * moved since the review. Changes nothing.
 */
export function refreshPullRequest(taskId: string): Promise<PullRequestRefresh> {
  return request(`${taskPath(taskId)}/pr/refresh`, pullRequestRefreshSchema, { method: "POST" });
}

/**
 * Re-review: queues a review of the commits pushed to a Review PR task's pull
 * request since its review; it stops at triage for a follow-up review.
 */
export function reReviewPullRequest(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/pr/re-review`, taskSchema, { method: "POST" });
}

/**
 * Stops a queued, running or waiting task; it ends interrupted and Resume
 * continues its session, or puts a task stopped at a gate back there.
 */
export function stopTask(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/stop`, taskSchema, { method: "POST" });
}

/**
 * Run now: lets a queued PR or issue task start alongside the task it waits
 * behind on the same pull request or issue; it still waits for a free slot in its repo.
 */
export function runTaskNow(taskId: string): Promise<Task> {
  return request(`${taskPath(taskId)}/parallel`, taskSchema, { method: "POST" });
}

/**
 * Deletes a task with its worktree and history; a delivered task keeps its
 * local branch and everything it sent.
 */
export function deleteTask(taskId: string): Promise<void> {
  return requestEmpty(taskPath(taskId), { method: "DELETE" });
}

/** What finishing the task would send, action by action. */
export function getDeliveryPlan(taskId: string): Promise<DeliveryPlan> {
  return request(`${taskPath(taskId)}/delivery`, deliveryPlanSchema);
}

/** Every running agent step with its task, oldest first. */
export function listActiveAgents(): Promise<ActiveAgentStep[]> {
  return request("/api/tasks/active-agents", activeAgentStepSchema.array());
}

/** When each done task was resolved. */
export function listDoneTimes(): Promise<TaskDoneTime[]> {
  return request("/api/tasks/done-times", taskDoneTimeSchema.array());
}

/** Each agent step's tokens and cost with its task. */
export function listUsage(): Promise<StepUsage[]> {
  return request("/api/tasks/usage", stepUsageSchema.array());
}

export function listRuns(taskId: string): Promise<Run[]> {
  return request(`${taskPath(taskId)}/runs`, runSchema.array());
}

export function listSteps(taskId: string, runId: string): Promise<Step[]> {
  return request(`${taskPath(taskId)}/runs/${encodeURIComponent(runId)}/steps`, stepSchema.array());
}

export function listStepEvents(taskId: string, stepId: string): Promise<StepEvent[]> {
  return request(
    `${taskPath(taskId)}/steps/${encodeURIComponent(stepId)}/events`,
    stepEventSchema.array(),
  );
}

/** The task branch's changes per fix round. */
export function listDiffs(taskId: string): Promise<TaskDiff[]> {
  return request(`${taskPath(taskId)}/diffs`, taskDiffSchema.array());
}

/** The task branch's whole diff from its fork point to HEAD; null before it has commits. */
export function getBranchDiff(taskId: string): Promise<BranchDiff | null> {
  return request(`${taskPath(taskId)}/branch-diff`, branchDiffSchema.nullable());
}

/** The inline review threads already on a PR task's pull request, or why they couldn't be read. */
export function getPullRequestComments(taskId: string): Promise<PullRequestComments> {
  return request(`${taskPath(taskId)}/pr-comments`, pullRequestCommentsSchema);
}

/** The files an implementer saved to `.blackwall/artifacts/`, newest first. */
export function listArtifacts(taskId: string): Promise<TaskArtifact[]> {
  return request(`${taskPath(taskId)}/artifacts`, taskArtifactSchema.array());
}

/** An artifact's URL; `?v=` changes when the file does, so a re-saved file isn't cached. */
export function artifactUrl(taskId: string, artifact: Pick<TaskArtifact, "path" | "modifiedAt">) {
  const path = artifact.path.split("/").map(encodeURIComponent).join("/");
  return `${taskPath(taskId)}/artifacts/${path}?v=${artifact.modifiedAt.getTime()}`;
}

/** A text artifact's contents, for its preview. */
export async function getArtifactText(
  taskId: string,
  artifact: Pick<TaskArtifact, "path" | "modifiedAt">,
): Promise<string> {
  return (await send(artifactUrl(taskId, artifact), {})).text();
}

/** Where the task's worktree is and whether it still exists (it may not after an import). */
export function getTaskWorktree(taskId: string): Promise<TaskWorktree> {
  return request(`${taskPath(taskId)}/worktree`, taskWorktreeSchema);
}

/** Download URL of a data export; without transcripts it leaves out agent messages and tool calls. */
export function exportDataUrl(includeTranscripts: boolean): string {
  return `/api/data/export?transcripts=${includeTranscripts ? 1 : 0}`;
}

/** Checks an export archive and lists the repos that need a merge-or-skip decision before import. */
export async function previewImport(file: Blob): Promise<DataImportPreview> {
  const res = await fetch("/api/data/import/preview", {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: file,
  });
  if (!res.ok) throw await errorFrom(res);
  return dataImportPreviewSchema.parse(await res.json());
}

/**
 * Merges an export archive into the data, with a decision for each repo the
 * preview reported; the server backs up the current database first.
 */
export async function importData(
  file: Blob,
  decisions: DataImportDecisions = {},
): Promise<DataImportResult> {
  const query =
    Object.keys(decisions).length > 0
      ? `?repos=${encodeURIComponent(JSON.stringify(decisions))}`
      : "";
  const res = await fetch(`/api/data/import${query}`, {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: file,
  });
  if (!res.ok) throw await errorFrom(res);
  return dataImportResultSchema.parse(await res.json());
}

export function listRepos(): Promise<RepoView[]> {
  return request("/api/repos", repoViewSchema.array());
}

export function addRepo(input: RepoInput): Promise<Repo> {
  return request("/api/repos", repoSchema, { method: "POST", body: input });
}

/** Registers every git repo under a root folder. */
export function scanRepos(input: RepoScanInput): Promise<RepoScanResult> {
  return request("/api/repos/scan", repoScanResultSchema, { method: "POST", body: input });
}

export function updateRepo(id: string, patch: RepoUpdate): Promise<Repo> {
  return request(at("/api/repos", id), repoSchema, { method: "PATCH", body: patch });
}

/**
 * Runs an agent CLI's check commands in the repo's folder with `input.env`
 * (possibly unsaved); with `prompt`, also one short read-only request.
 */
export function checkRepoCli(id: string, input: CliCheckInput): Promise<CliCheckResult> {
  return request(`${at("/api/repos", id)}/cli-check`, cliCheckResultSchema, {
    method: "POST",
    body: input,
  });
}

/**
 * Sets and unsets some of the repo's variables for one CLI; the server merges
 * them into the stored ones, so other names and CLIs stay as they are.
 */
export function updateRepoCliEnv(id: string, change: RepoCliEnvChange): Promise<Repo> {
  return request(`${at("/api/repos", id)}/cli-env`, repoSchema, { method: "POST", body: change });
}

/** Sets the manual order; `ids` must list every repo once. */
export function reorderRepos(ids: string[]): Promise<RepoView[]> {
  return request("/api/repos/reorder", repoViewSchema.array(), {
    method: "POST",
    body: { ids },
  });
}

export function deleteRepo(id: string): Promise<void> {
  return requestEmpty(at("/api/repos", id), { method: "DELETE" });
}

/** Every repo's latest Run project run. */
export function listProjectRuns(): Promise<ProjectRun[]> {
  return request("/api/project-runs", projectRunSchema.array());
}

const runPath = (repoId: string) => `${at("/api/repos", repoId)}/run`;

/** Starts the repo's run commands; answers 409 while a run is active. */
export function startProjectRun(repoId: string): Promise<ProjectRun> {
  return request(runPath(repoId), projectRunSchema, { method: "POST" });
}

/** Stops the repo's run; resolves once its processes are gone. */
export function stopProjectRun(repoId: string): Promise<void> {
  return requestEmpty(runPath(repoId), { method: "DELETE" });
}

/** The tail of the repo's latest run's output; null before its first run. */
export function getProjectRunOutput(repoId: string): Promise<ProjectRunOutput | null> {
  return request(`${runPath(repoId)}/output`, projectRunOutputSchema.nullable());
}

/**
 * Renames the repo on GitHub, in `origin` and on disk. A failed step comes
 * back in the result's `failed`; calling it again with the same name resumes.
 */
export function renameRepo(id: string, name: string): Promise<RepoRenameResult> {
  return request(`${at("/api/repos", id)}/rename`, repoRenameResultSchema, {
    method: "POST",
    body: { name },
  });
}

/**
 * Points the repo at the folder the user moved or renamed it to; its task
 * worktrees follow. Resolves to the repo at its new path.
 */
export function relocateRepo(id: string, path: string): Promise<Repo> {
  return request(`${at("/api/repos", id)}/relocate`, repoRelocateResultSchema, {
    method: "POST",
    body: { path },
  }).then((result) => result.repo);
}

/** Re-reads the repo's origin remote and its connection; a missing folder is a `StaleRepoError`. */
export function refreshRepo(id: string): Promise<Repo> {
  return request(`${at("/api/repos", id)}/refresh`, repoSchema, { method: "POST" });
}

/** Local main vs origin/main as of the last fetch; `null` without both refs. */
export function getRepoSync(id: string): Promise<RepoSync | null> {
  return request(`${at("/api/repos", id)}/sync`, repoSyncSchema.nullable());
}

/** Pushes the repo's local main to origin (the user confirmed); returns the fresh status. */
export function pushRepo(id: string): Promise<RepoSync | null> {
  return request(`${at("/api/repos", id)}/push`, repoSyncSchema.nullable(), { method: "POST" });
}

/** The working copy's files and changes, for the Code view. */
export function getRepoTree(id: string): Promise<RepoTree> {
  return request(`${at("/api/repos", id)}/code/tree`, repoTreeSchema);
}

/** One working-copy file by its repo-relative path. */
export function getRepoFile(id: string, path: string): Promise<RepoFile> {
  return request(
    `${at("/api/repos", id)}/code/file?path=${encodeURIComponent(path)}`,
    repoFileSchema,
  );
}

/** The URL a working-copy image loads from, for `<img src>` (same-origin, so the cookie goes along). */
export function repoCodeImageUrl(id: string, path: string): string {
  return `${at("/api/repos", id)}/code/raw?path=${encodeURIComponent(path)}`;
}

/** Commits every change in the repo's own folder; refused when it is no longer on `branch`. */
export function commitRepo(id: string, input: RepoCommitInput): Promise<RepoCommitResult> {
  return request(`${at("/api/repos", id)}/code/commit`, repoCommitResultSchema, {
    method: "POST",
    body: input,
  });
}

/** Check commands suggested from the repo's build files; a missing folder is a `StaleRepoError`. */
export function suggestedChecks(id: string): Promise<string[]> {
  return request(`${at("/api/repos", id)}/suggested-checks`, repoSchema.shape.checkCommands);
}

/** Setup commands suggested from the repo's lockfiles; a missing folder is a `StaleRepoError`. */
export function suggestedSetup(id: string): Promise<string[]> {
  return request(`${at("/api/repos", id)}/suggested-setup`, repoSchema.shape.setupCommands);
}

/** Run commands suggested from the repo's build files; a missing folder is a `StaleRepoError`. */
export function suggestedRun(id: string): Promise<string[]> {
  return request(`${at("/api/repos", id)}/suggested-run`, repoSchema.shape.runCommands);
}

const backlogPath = (repoId: string) => `${at("/api/repos", repoId)}/backlog`;

/** The repo's backlog in pick order, each item with the dependencies still holding it back. */
export function listBacklog(repoId: string): Promise<BacklogItemView[]> {
  return request(backlogPath(repoId), backlogItemViewSchema.array());
}

export function createBacklogItem(
  repoId: string,
  input: NewBacklogItemInput,
): Promise<BacklogItem> {
  return request(backlogPath(repoId), backlogItemSchema, { method: "POST", body: input });
}

/** Edits a waiting or paused item; a promoted item answers 409. */
export function updateBacklogItem(
  repoId: string,
  id: string,
  patch: UpdateBacklogItemInput,
): Promise<BacklogItem> {
  return request(at(backlogPath(repoId), id), backlogItemSchema, { method: "PATCH", body: patch });
}

export function deleteBacklogItem(repoId: string, id: string): Promise<void> {
  return requestEmpty(at(backlogPath(repoId), id), { method: "DELETE" });
}

/** Promotes the item now: the server creates a normal queued task from it. */
export function runBacklogItem(repoId: string, id: string): Promise<Task> {
  return request(`${at(backlogPath(repoId), id)}/run`, taskSchema, { method: "POST" });
}

const memoriesPath = (repoId: string) => `${at("/api/repos", repoId)}/memories`;

/** The repo's active notes (pinned first, then newest) and its held ones. */
export function listMemories(repoId: string): Promise<RepoMemories> {
  return request(memoriesPath(repoId), repoMemoriesSchema);
}

export function createMemory(repoId: string, input: MemoryInput): Promise<Memory> {
  return request(memoriesPath(repoId), memorySchema, { method: "POST", body: input });
}

/** Edits or pins a note; the server marks it edited, so Summarize never replaces it. */
export function updateMemory(repoId: string, id: string, patch: MemoryUpdate): Promise<Memory> {
  return request(at(memoriesPath(repoId), id), memorySchema, { method: "PATCH", body: patch });
}

export function deleteMemory(repoId: string, id: string): Promise<void> {
  return requestEmpty(at(memoriesPath(repoId), id), { method: "DELETE" });
}

/** Whether the repo's memory backfill runs, its counts and the past tasks it has left. */
export function memoryBackfillStatus(repoId: string): Promise<MemoryBackfillStatus> {
  return request(`${memoriesPath(repoId)}/backfill`, memoryBackfillStatusSchema);
}

/** Starts learning notes from the repo's past tasks; 409 while a pass runs. */
export function startMemoryBackfill(repoId: string): Promise<MemoryBackfillStatus> {
  return request(`${memoriesPath(repoId)}/backfill`, memoryBackfillStatusSchema, {
    method: "POST",
  });
}

/** Whether the server can transcribe speech with the chosen model, and why not. */
export function getVoiceStatus(): Promise<VoiceStatus> {
  return request("/api/voice/status", voiceStatusSchema);
}

/** The server's speech model download: which model, its phase and progress. */
export function getVoiceDownload(): Promise<VoiceDownload> {
  return request("/api/voice/download", voiceDownloadSchema);
}

/** Starts downloading a speech model on the server; answers 409 while one is downloading. */
export function downloadVoiceModel(model: VoiceModelId): Promise<VoiceDownload> {
  return request("/api/voice/download", voiceDownloadSchema, {
    method: "POST",
    body: { model },
  });
}

/**
 * The text spoken in mono samples at `VOICE_SAMPLE_RATE`, transcribed on the
 * server. Only the view's own samples are sent, even for a subarray.
 */
export async function transcribeVoice(samples: Float32Array): Promise<string> {
  const { text } = await request("/api/voice/transcribe", voiceTranscriptSchema, {
    method: "POST",
    raw: samples.slice().buffer,
  });
  return text;
}

/** Voice control as every client sees it: the last command and the open task draft. */
export function getVoiceState(): Promise<VoiceState> {
  return request("/api/voice", voiceStateSchema);
}

/**
 * Runs a transcript as a command on the repo; answers 409 while the last one still runs.
 * `taskId` is the task open in this tab; `discover` says the tab is in Discover, with
 * `explorationId` open there.
 */
export function sendVoiceCommand(
  repoId: string,
  text: string,
  context: {
    taskId?: string | undefined;
    discover?: boolean | undefined;
    explorationId?: string | undefined;
  } = {},
): Promise<VoiceState> {
  return request("/api/voice/commands", voiceStateSchema, {
    method: "POST",
    body: {
      repoId,
      text,
      clientId: VOICE_CLIENT_ID,
      ...(context.taskId ? { taskId: context.taskId } : {}),
      ...(context.discover ? { discover: true } : {}),
      ...(context.explorationId ? { explorationId: context.explorationId } : {}),
    },
  });
}

/** Creates the voice draft's task from its form; 409 when it was already created or closed. */
export function submitVoiceDraft(id: string, input: NewBacklogItemInput): Promise<BacklogItem> {
  return request(`${at("/api/voice/draft", id)}/submit`, backlogItemSchema, {
    method: "POST",
    body: input,
  });
}

/** Closes the voice draft; a draft already gone is ignored. */
export function clearVoiceDraft(id: string): Promise<void> {
  return requestEmpty(at("/api/voice/draft", id), { method: "DELETE" });
}

/** Which conversation: the repo's chat, a task's own (`taskId`), or a Discover exploration's. */
export type ChatTarget =
  { repoId: string; taskId?: string | undefined } | { explorationId: string };

/** The conversation's path. */
export function chatPath(target: ChatTarget): string {
  if ("explorationId" in target) return `${at("/api/explorations", target.explorationId)}/chat`;
  return target.taskId
    ? `${at(`${at("/api/repos", target.repoId)}/tasks`, target.taskId)}/chat`
    : `${at("/api/repos", target.repoId)}/chat`;
}

/** A conversation; `busy` and `activity` are live only. */
export function getChat(target: ChatTarget): Promise<ChatState> {
  return request(chatPath(target), chatStateSchema);
}

/**
 * Sends a message to a conversation; the answer arrives as `chat.upserted`.
 * `/clear` starts that conversation over; any other text answers 409 while it
 * still answers.
 */
export function sendChat(target: ChatTarget, text: string): Promise<ChatState> {
  return request(chatPath(target), chatStateSchema, {
    method: "POST",
    body: { text },
  });
}

/** Records that a proposed action was applied, so its card stays done; 404 once the chat is cleared. */
export function markChatActionApplied(target: ChatTarget, actionId: string): Promise<ChatState> {
  return request(`${at(`${chatPath(target)}/actions`, actionId)}/applied`, chatStateSchema, {
    method: "POST",
  });
}

/** Adds an action to an assistant message, e.g. to turn a reply into a task; 404 once the chat is cleared. */
export function addChatAction(
  target: ChatTarget,
  messageId: string,
  proposal: ChatActionProposal,
): Promise<ChatState> {
  return request(`${at(`${chatPath(target)}/messages`, messageId)}/actions`, chatStateSchema, {
    method: "POST",
    body: proposal,
  });
}

/** Discover's explorations, newest-updated first. */
export function listExplorations(): Promise<Exploration[]> {
  return request("/api/explorations", explorationSchema.array());
}

/** Starts an exploration; with `message`, sends it as the first (404 for an unknown repo). */
export function createExploration(input: NewExplorationInput): Promise<Exploration> {
  return request("/api/explorations", explorationSchema, { method: "POST", body: input });
}

/** Renames an exploration or changes its scope. */
export function updateExploration(id: string, patch: ExplorationPatch): Promise<Exploration> {
  return request(at("/api/explorations", id), explorationSchema, {
    method: "PATCH",
    body: patch,
  });
}

/** The user has seen the exploration's latest reply. */
export function markExplorationRead(id: string): Promise<void> {
  return requestEmpty(`${at("/api/explorations", id)}/read`, { method: "POST" });
}

/** Deletes an exploration, ending its running answer. */
export function deleteExploration(id: string): Promise<void> {
  return requestEmpty(at("/api/explorations", id), { method: "DELETE" });
}

/** Sets the manual order; `ids` must list every item of the repo once. */
export function reorderBacklog(repoId: string, ids: string[]): Promise<BacklogItem[]> {
  return request(`${backlogPath(repoId)}/reorder`, backlogItemSchema.array(), {
    method: "POST",
    body: { ids },
  });
}

export function getBacklogRunner(repoId: string): Promise<RepoBacklogRunner> {
  return request(`${backlogPath(repoId)}/runner`, repoBacklogRunnerSchema);
}

export function setBacklogRunner(
  repoId: string,
  patch: RepoBacklogRunnerUpdate,
): Promise<RepoBacklogRunner> {
  return request(`${backlogPath(repoId)}/runner`, repoBacklogRunnerSchema, {
    method: "PATCH",
    body: patch,
  });
}

/** Clears a halt so the runner moves on with the backlog. */
export function resumeBacklogRunner(repoId: string): Promise<RepoBacklogRunner> {
  return request(`${backlogPath(repoId)}/runner/resume`, repoBacklogRunnerSchema, {
    method: "POST",
  });
}

/** Usage-limit state per agent CLI. */
export function getQuota(): Promise<QuotaState[]> {
  return request("/api/quota", quotaStateSchema.array());
}

export function listAgents(): Promise<Agent[]> {
  return request("/api/agents", agentSchema.array());
}

export function createAgent(input: AgentInput): Promise<Agent> {
  return request("/api/agents", agentSchema, { method: "POST", body: input });
}

export function updateAgent(id: string, patch: AgentUpdate): Promise<Agent> {
  return request(at("/api/agents", id), agentSchema, { method: "PATCH", body: patch });
}

export function deleteAgent(id: string): Promise<void> {
  return requestEmpty(at("/api/agents", id), { method: "DELETE" });
}

/** The default agent per role. */
export function getRoleDefaults(): Promise<RoleAgents> {
  return request("/api/agents/role-defaults", roleAgentsSchema);
}

/** Replaces the role defaults. */
export function setRoleDefaults(roles: RoleAgents): Promise<RoleAgents> {
  return request("/api/agents/role-defaults", roleAgentsSchema, { method: "PUT", body: roles });
}

/** Agent CLIs found on PATH at server start, with their versions. */
export function listClis(): Promise<CliStatus[]> {
  return request("/api/clis", cliStatusSchema.array());
}

/** Database, disk and runtime facts; `worktreeSizes` also walks every worktree (slow). */
export function getSystemInfo(worktreeSizes = false): Promise<SystemInfo> {
  return request("/api/system" + (worktreeSizes ? "?worktreeSizes=1" : ""), systemInfoSchema);
}

/** VACUUMs the database; refused (409) while a task is running. */
export function compactDatabase(): Promise<CompactResult> {
  return request("/api/system/compact", compactResultSchema, { method: "POST" });
}

export function listTags(): Promise<string[]> {
  return request("/api/tags", tagListInputSchema.shape.tags);
}

export function setTags(tags: string[]): Promise<string[]> {
  return request("/api/tags", tagListInputSchema.shape.tags, { method: "PUT", body: { tags } });
}

export function getSettings(): Promise<GeneralSettings> {
  return request("/api/settings", generalSettingsSchema);
}

export function updateSettings(patch: GeneralSettingsUpdate): Promise<GeneralSettings> {
  return request("/api/settings", generalSettingsSchema, { method: "PATCH", body: patch });
}

export function listConnections(): Promise<ConnectionView[]> {
  return request("/api/connections", connectionViewSchema.array());
}

export function createConnection(input: ConnectionInput): Promise<ConnectionView> {
  return request("/api/connections", connectionViewSchema, { method: "POST", body: input });
}

export function deleteConnection(id: string): Promise<void> {
  return requestEmpty(at("/api/connections", id), { method: "DELETE" });
}

/** Removes the connection's keychain token (an env override, if set, still applies). */
export function forgetToken(id: string): Promise<ConnectionView> {
  return request(`${at("/api/connections", id)}/token`, connectionViewSchema, {
    method: "DELETE",
  });
}

/** The connection for a git remote or Jira URL; throws `MissingCredentialError` without a token. */
export function resolveConnection(target: ResolveConnectionInput): Promise<ConnectionView> {
  return request("/api/connections/resolve", connectionViewSchema, {
    method: "POST",
    body: target,
  });
}

export function testConnection(id: string): Promise<ConnectionTestResult> {
  return request(`/api/connections/${encodeURIComponent(id)}/test`, connectionTestResultSchema, {
    method: "POST",
  });
}

export interface CredentialInput {
  token: string;
  /** Jira account email; needed only when a Jira connection is created. */
  email?: string;
}

/**
 * Stores the token a `MissingCredential` asked for: on the existing connection,
 * or on a new connection for the host (named after it) when there is none.
 */
export function saveCredential(
  missing: MissingCredential,
  { token, email }: CredentialInput,
): Promise<ConnectionView> {
  if (missing.connectionId) {
    return request(
      `/api/connections/${encodeURIComponent(missing.connectionId)}/token`,
      connectionViewSchema,
      { method: "PUT", body: { token } },
    );
  }
  return createConnection({
    name: missing.host,
    kind: missing.kind,
    baseUrl: `https://${missing.host}`,
    authMeta: missing.kind === "jira" ? { [JIRA_EMAIL_META]: email ?? "" } : {},
    token,
  });
}

/**
 * Runs `action`; when it fails with `MissingCredentialError`, asks for the
 * credential via `prompt` and retries once it is saved. A cancelled prompt
 * rethrows the error.
 */
export async function runWithCredential<T>(
  action: () => Promise<T>,
  prompt: (missing: MissingCredential) => Promise<boolean>,
): Promise<T> {
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof MissingCredentialError)) throw error;
      if (!(await prompt(error.missing))) throw error;
    }
  }
}

export function socketUrl(location: Pick<Location, "protocol" | "host">): string {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${WS_PATH}`;
}
