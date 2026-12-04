import {
  AGENT_ROLES,
  agentCliFor,
  agentClisSchema,
  isGatingSeverity,
  JIRA_KEY_PATTERN,
  MAX_FOLLOW_UPS,
  needsDecision,
  ORIGIN_KINDS,
  PR_MODES,
  roleAgentsSchema,
  TRIAGE_MODES,
  TASK_STOPPED_ERROR,
  type ConnectionView,
  type Agent,
  type AgentCli,
  type AgentClis,
  type DeliveryAction,
  type DeliveryPlan,
  type DeliveryTarget,
  type Finding,
  type Gate,
  type GrillQuestion,
  type OriginKind,
  type PrMode,
  type PullRequestThread,
  type RoleAgents,
  type Severity,
  type Stage,
  type Step,
  type StepEvent,
  type Task,
  type TaskCi,
  type TriageMode,
} from "@blackwall/shared";
import { uiStageIndex } from "./inbox";

// ---------------------------------------------------------------------------
// Tabs and the needs-you banner
// ---------------------------------------------------------------------------

export const TASK_TABS = [
  "context",
  "plan",
  "grill",
  "output",
  "findings",
  "diff",
  "artifacts",
  "checks",
  "finish",
] as const;
export type TaskTab = (typeof TASK_TABS)[number];

export const TAB_LABELS: Record<TaskTab, string> = {
  context: "Context",
  plan: "Plan",
  grill: "Grill",
  output: "Agent output",
  findings: "Findings",
  diff: "Diff",
  artifacts: "Artifacts",
  checks: "Checks",
  finish: "Finish",
};

/** Review PR tasks deliver at the triage gate: the review is posted from the Finish tab. */
export function isReviewTriage(task: Pick<Task, "mode" | "gate">): boolean {
  return task.mode === "review" && task.gate === "triage";
}

/** Whether the Finish tab (summary and outbound actions) applies yet. */
export function hasFinish(task: Pick<Task, "mode" | "gate" | "status" | "summary">): boolean {
  return (
    task.gate === "finish" ||
    isReviewTriage(task) ||
    task.status === "done" ||
    task.summary !== null
  );
}

/** Whether archiving removed the task's worktree; its diffs are still served. */
export function worktreeRemoved(task: Pick<Task, "worktreeRemovedAt">): boolean {
  return task.worktreeRemovedAt !== null;
}

/** Whether the task has (or had, until archiving removed it) a worktree. */
export function hasWorktree(task: Pick<Task, "worktreePath" | "worktreeRemovedAt">): boolean {
  return task.worktreePath !== null || worktreeRemoved(task);
}

/** Tabs that have nothing to show before the task reaches their stage. */
export function isTabEnabled(task: Task, tab: TaskTab): boolean {
  const stage = uiStageIndex(task);
  switch (tab) {
    case "plan":
    case "grill":
      return task.mode !== "review";
    case "findings":
      return stage >= 4;
    case "checks":
      return task.mode !== "review" && stage >= 3;
    case "diff":
      return hasWorktree(task);
    case "artifacts":
      return task.mode !== "review" && hasWorktree(task);
    case "finish":
      return hasFinish(task);
    default:
      return true;
  }
}

/** The tab a task opens on: wherever the user is needed, else where the work is. */
export function defaultTab(task: Task): TaskTab {
  if (task.status === "needs-you") {
    switch (task.gate) {
      case "questions":
        return "grill";
      case "plan-approval":
        return "plan";
      case "triage":
        return task.mode === "review" ? "finish" : "findings";
      case "escalation":
        return "findings";
      case "finish":
        return "finish";
    }
  }
  if (task.status === "running" || task.status === "queued") {
    return task.stage ? "output" : "context";
  }
  if (task.status === "done") return "finish";
  // Waiting on its subtasks: the Plan tab lists them.
  if (task.status === "waiting") return "plan";
  return "context";
}

export interface TabSignalState {
  /** The gate before this signal change. */
  previousGate: Gate | null;
  /** Whether the user is being held on Grill after answering the last question. */
  holdingGrill: boolean;
  /** The tab the user is on. */
  tab: TaskTab;
}

/**
 * The tab to show when the task's `status:gate` signal changes.
 *
 * The final grill answer sends the task to `queued` (gate cleared) and the runner
 * then moves it to `running`, so the client sees `needs-you:questions` →
 * `queued:null` → `running:null`, or a single coalesced step. Only the first step
 * comes from the questions gate, so the hold is a sticky flag: it starts there,
 * survives every gate-less queued/running signal, and ends at the next needs-you
 * gate, a terminal status, or the user's own tab choice. `flash` is true only on
 * the step that starts the hold, so the Agent output tab flashes once per round.
 */
export function tabOnSignal(
  task: Task,
  { previousGate, holdingGrill, tab }: TabSignalState,
): { tab: TaskTab; holdingGrill: boolean; flash: boolean } {
  if (task.mode === "review" && tab === "diff") return { tab, holdingGrill: false, flash: false };
  if (
    tab === "grill" &&
    task.gate === null &&
    (task.status === "queued" || task.status === "running") &&
    (previousGate === "questions" || holdingGrill)
  ) {
    return { tab: "grill", holdingGrill: true, flash: !holdingGrill };
  }
  return { tab: defaultTab(task), holdingGrill: false, flash: false };
}

export interface BannerCopy {
  title: string;
  detail: string;
}

/** Why a needs-you task waits on the user, and what resolves it; or that it is finishing. */
export function gateBanner(
  task: Pick<Task, "gate" | "mode" | "delivering">,
  {
    openQuestions,
    blocking,
    round,
    undecided = 0,
  }: { openQuestions: number; blocking: number; round: number; undecided?: number },
): BannerCopy {
  if (task.delivering) {
    return {
      title: "Finishing",
      detail:
        "Carrying out the actions you confirmed. Rebase conflicts go to the implementer, so this can take a while.",
    };
  }
  switch (task.gate) {
    case "questions":
      return {
        title: `${openQuestions} ${openQuestions === 1 ? "question needs" : "questions need"} your decision`,
        detail:
          "The plan reviewers asked things only you can answer. Answers go back to the planner, who revises the plan.",
      };
    case "plan-approval":
      return {
        title: "Plan ready for approval",
        detail: "Nothing in the worktree changes until you approve. Request changes to re-plan.",
      };
    case "triage":
      return task.mode === "review"
        ? {
            title: "Review ready to post",
            detail:
              "Pick the findings to post as review comments on the pull request, or ask the reviewers to look again below.",
          }
        : blocking === 0
          ? {
              title: `${undecided} Medium ${undecided === 1 ? "finding needs" : "findings need"} your call`,
              detail:
                "Force fix or ignore each one. Ones from earlier rounds may already be fixed. Force-fixed ones get a fix round; otherwise the task moves on to Finish.",
            }
          : {
              title:
                round === 0
                  ? "First review paused for your triage"
                  : `Fix round ${round} paused for your triage`,
              detail: `${blocking} gating ${blocking === 1 ? "finding" : "findings"}. Force fix or ignore them, then start fix round ${round + 1}.${undecided > 0 ? ` Also decide on ${undecided} Medium ${undecided === 1 ? "finding" : "findings"}.` : ""}`,
            };
    case "escalation":
      return {
        title: `Review loop stopped after fix round ${round}`,
        detail: `${blocking} gating ${blocking === 1 ? "finding is" : "findings are"} still open. Accept the code as it is, or run one more fix round.${undecided > 0 ? ` To accept, first force fix or ignore each of the ${undecided} open ${undecided === 1 ? "finding" : "findings"}.` : ""}`,
      };
    case "finish":
      return {
        title: "Ready to finish",
        detail: "Review exactly what leaves this machine, then confirm.",
      };
    default:
      return { title: "Needs you", detail: "" };
  }
}

/** The needs-you banner of a done task whose CI failed. */
export function ciBanner(ci: Pick<TaskCi, "sha" | "checks">): BannerCopy {
  const failed = ci.checks.filter((c) => c.state === "failed").length;
  return {
    title: `CI failed on ${ci.sha.slice(0, 7)}`,
    detail: `${failed} ${failed === 1 ? "check" : "checks"} failed. Fix CI runs a fix round with the failing logs, then code review, and stops at Finish so you can push again.`,
  };
}

/** Grill questions only the user can answer that are still open. */
export function openQuestionCount(questions: readonly GrillQuestion[]): number {
  return questions.filter((q) => q.needsHuman && q.answer === null).length;
}

// ---------------------------------------------------------------------------
// Diff comments
// ---------------------------------------------------------------------------

/**
 * Whether the user can comment on the diff's hunks: a work task waiting on
 * them at finish, triage or escalation, or a review task waiting at triage,
 * and not delivering. Never a task split into subtasks: it has no code of its own.
 */
export function canCommentOnDiff(
  task: Pick<Task, "status" | "mode" | "gate" | "delivering"> & Partial<Pick<Task, "subtasks">>,
): boolean {
  if (task.status !== "needs-you" || task.delivering) return false;
  if ((task.subtasks?.length ?? 0) > 0) return false;
  if (task.mode === "review") return task.gate === "triage";
  return task.gate === "finish" || task.gate === "triage" || task.gate === "escalation";
}

/**
 * Whether the user can step through the diff's hunks: a review task at any
 * time (its findings and the PR's comments show up as they arrive, though
 * sending waits for {@link canCommentOnDiff}), a work task only when it can
 * comment.
 */
export function canStepThroughDiff(
  task: Pick<Task, "status" | "mode" | "gate" | "delivering"> & Partial<Pick<Task, "subtasks">>,
): boolean {
  return task.mode === "review" || canCommentOnDiff(task);
}

/**
 * Whether sending hunk comments starts a fix round straight away: a work task
 * at finish or escalation. A review task's comments only join its findings.
 */
export function diffCommentsRunFixRound(task: Pick<Task, "mode" | "gate">): boolean {
  return task.mode !== "review" && (task.gate === "finish" || task.gate === "escalation");
}

// ---------------------------------------------------------------------------
// Deleting findings and picking them to post
// ---------------------------------------------------------------------------

/**
 * Whether the user can delete a finding: a review task waiting at triage and
 * not delivering, and a finding neither merged into another nor fixed.
 */
export function canDeleteFinding(
  task: Pick<Task, "status" | "mode" | "gate" | "delivering">,
  finding: Pick<Finding, "status">,
): boolean {
  return (
    task.status === "needs-you" &&
    task.mode === "review" &&
    task.gate === "triage" &&
    !task.delivering &&
    finding.status !== "merged" &&
    finding.status !== "fixed"
  );
}

/**
 * Whether the user can force fix / force ignore a finding: only in a work
 * task; a review task's findings are picked for posting at the end instead.
 */
export function canOverrideFinding(task: Pick<Task, "mode">): boolean {
  return task.mode !== "review";
}

/**
 * Whether a done Review PR task can refresh its pull request and re-review
 * the commits pushed since: it posted its review.
 */
export function canReReview(task: Pick<Task, "status" | "mode" | "deliveryTargets">): boolean {
  return (
    task.status === "done" && task.mode === "review" && task.deliveryTargets.includes("pr-review")
  );
}

/**
 * Whether a done work task can fetch its pull request's comments for a fix
 * round: its delivery opened the PR.
 */
export function canFixPrComments(task: Pick<Task, "status" | "mode" | "deliveryTargets">): boolean {
  return (
    task.status === "done" && task.mode !== "review" && task.deliveryTargets.includes("open-pr")
  );
}

/**
 * Picks survive a delivery-plan refetch: earlier picks still offered stay,
 * newly offered findings start picked.
 */
export function carryPicks(
  previous: { offered: ReadonlySet<string>; picked: ReadonlySet<string> } | undefined,
  offered: readonly string[],
): Set<string> {
  if (!previous) return new Set(offered);
  return new Set(offered.filter((id) => previous.picked.has(id) || !previous.offered.has(id)));
}

// ---------------------------------------------------------------------------
// Stop, archive and delete
// ---------------------------------------------------------------------------

/**
 * Queued and running tasks can be stopped, and so can a task waiting at a
 * gate unless it is delivering.
 */
export function canStop(task: Pick<Task, "status" | "delivering">): boolean {
  return (
    task.status === "queued" ||
    task.status === "running" ||
    (task.status === "needs-you" && !task.delivering)
  );
}

/**
 * Done tasks not yet archived can be archived, and so can delivered ones that
 * failed or were stopped (say, in a Fix CI round); archiving keeps the status.
 * (The server also takes a failed delivery attempt that already sent something.)
 */
export function canArchive(task: Pick<Task, "status" | "archivedAt" | "deliveryTargets">): boolean {
  if (task.archivedAt !== null) return false;
  if (task.status === "done") return true;
  return (
    (task.status === "failed" || task.status === "interrupted") && task.deliveryTargets.length > 0
  );
}

/** An interrupted task the user stopped, as opposed to a shutdown or a usage limit. */
export function isStoppedByUser(task: Pick<Task, "status" | "error">): boolean {
  return task.status === "interrupted" && task.error === TASK_STOPPED_ERROR;
}

/**
 * What deleting the task removes, for the confirm dialog. A delivered task
 * keeps its local branch and everything it sent.
 */
export function deleteTaskCopy(
  task: Pick<Task, "status" | "origin" | "branch" | "worktreePath" | "deliveryTargets">,
): string {
  const stopFirst =
    task.status === "queued" || task.status === "running"
      ? "Stops the task, then removes "
      : "Removes ";
  if (task.deliveryTargets.length > 0) {
    if (!task.worktreePath)
      return `${stopFirst}the task and all run history. What it delivered stays.`;
    return task.branch
      ? `${stopFirst}the worktree and all run history. The branch ${task.branch} stays, and so does what it delivered (pushed branch, pull request, comments).`
      : `${stopFirst}the worktree and all run history. What it delivered stays.`;
  }
  if (!task.worktreePath) return `${stopFirst}the task and all run history.`;
  if (task.origin.kind === "github-pr") {
    return `${stopFirst}the worktree and all run history. The PR branch${task.branch ? ` ${task.branch}` : ""} stays.`;
  }
  return task.branch
    ? `${stopFirst}the worktree, the local branch ${task.branch} and all run history.`
    : `${stopFirst}the worktree and all run history.`;
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

/** Findings to list: merged duplicates are folded into the finding they were merged into. */
export function visibleFindings(findings: readonly Finding[]): Finding[] {
  return findings.filter((f) => f.status !== "merged");
}

/**
 * The task's findings to show: the {@link visibleFindings}, and for a review
 * task only its latest run's, as a re-review posts only its own and its diff
 * covers only the commits since the last review.
 */
export function currentFindings(
  task: Pick<Task, "mode">,
  findings: readonly Finding[],
  latestRunId: string | undefined,
): Finding[] {
  const visible = visibleFindings(findings);
  if (task.mode !== "review" || latestRunId === undefined) return visible;
  return visible.filter((f) => f.runId === latestRunId);
}

/**
 * Findings that need the user's fix-or-ignore decision before `gate` lets
 * the task on: at triage the open Medium ones (open Critical/High ones go
 * into the fix round), at escalation and finish every open Critical, High
 * and Medium one (see `needsDecision`). None at other gates.
 */
export function undecidedFindings(gate: Gate | null, findings: readonly Finding[]): Finding[] {
  switch (gate) {
    case "triage":
      return findings.filter((f) => f.status === "open" && f.severity === "medium");
    case "escalation":
    case "finish":
      return findings.filter(needsDecision);
    default:
      return [];
  }
}

/** A finding still gating the loop: Critical/High and neither fixed nor ignored, or force-fixed. */
export function isBlocking(finding: Pick<Finding, "severity" | "status">): boolean {
  return (
    finding.status === "force-fix" ||
    (isGatingSeverity(finding.severity) && finding.status === "open")
  );
}

export function severityCounts(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Open findings first, then by severity, then newest round first. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  const settled = (f: Finding) => (f.status === "fixed" ? 1 : 0);
  return findings.toSorted(
    (a, b) =>
      settled(a) - settled(b) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      b.round - a.round,
  );
}

/** `src/a.ts:12` or `src/a.ts:12-14`; null for findings not tied to a file. */
export function findingLocation(f: Pick<Finding, "file" | "lineStart" | "lineEnd">): string | null {
  if (!f.file) return null;
  if (f.lineStart == null) return f.file;
  const end = f.lineEnd != null && f.lineEnd !== f.lineStart ? `-${f.lineEnd}` : "";
  return `${f.file}:${f.lineStart}${end}`;
}

/**
 * A one-line plain-text preview of a finding's Markdown explanation: the
 * first line with text outside code fences, with simple Markdown markers
 * stripped. A heuristic; "" when nothing is left.
 */
export function findingPreview(explanation: string): string {
  let fenced = false;
  for (const raw of explanation.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fenced = !fenced;
      continue;
    }
    if (fenced || line === "" || /^#+$/.test(line)) continue;
    const text = line
      .replace(/^(?:[#>]+|[-*+]|\d+[.)])\s+/, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__|`/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text !== "") return text;
  }
  return "";
}

// ---------------------------------------------------------------------------
// Agent output
// ---------------------------------------------------------------------------

export type TranscriptItem =
  | { kind: "message"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      name: string;
      target: string;
      input: unknown;
      output: string | null;
      isError: boolean;
    }
  | {
      kind: "subagent";
      key: string;
      /** The id of the `Agent` tool call that started the sub-agent. */
      id: string;
      name: string;
      target: string;
      agentType: string;
      description: string | null;
      input: unknown;
      /** The sub-agent's report: the `Agent` call's result, null while it runs. */
      output: string | null;
      isError: boolean;
      items: TranscriptItem[];
    }
  | { kind: "error"; key: string; message: string }
  | { kind: "check"; key: string; check: CheckRun }
  | { kind: "note"; key: string; text: string };

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;
type SubagentItem = Extract<TranscriptItem, { kind: "subagent" }>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

const TARGET_KEYS = ["file_path", "path", "command", "pattern", "url", "query", "description"];

/** The one argument that says what a tool call touched: a file, a command, a pattern. */
export function toolTarget(input: unknown): string {
  const fields = record(input);
  for (const key of TARGET_KEYS) {
    const value = fields[key];
    if (typeof value === "string" && value.trim()) return value.trim().split("\n")[0]!;
  }
  if (input === undefined || input === null) return "";
  const json = JSON.stringify(input);
  return json === "{}" ? "" : json.length > 120 ? `${json.slice(0, 119)}…` : json;
}

/**
 * Folds a step's event log into what the transcript shows: assistant text,
 * tool calls paired with their results, errors and check commands. Session,
 * usage and result bookkeeping is left out. A sub-agent's messages and tool
 * calls (those with a `parentId`) nest under the `Agent` call that started
 * it; ones whose parent never showed up stay at the top level.
 */
export function buildTranscript(events: readonly StepEvent[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  // Each tool call with the list that holds it, so it can become a sub-agent group in place.
  const tools = new Map<string, { item: ToolItem | SubagentItem; list: TranscriptItem[] }>();
  const groups = new Map<string, SubagentItem>();
  const checks = new Map<string, Extract<TranscriptItem, { kind: "check" }>>();

  const groupFor = (id: string): SubagentItem | undefined => {
    const existing = groups.get(id);
    if (existing) return existing;
    const tool = tools.get(id);
    if (!tool || tool.item.kind !== "tool") return undefined;
    const input = record(tool.item.input);
    const group: SubagentItem = {
      kind: "subagent",
      key: tool.item.key,
      id,
      name: tool.item.name,
      target: tool.item.target,
      agentType: typeof input.subagent_type === "string" ? input.subagent_type : "general-purpose",
      description: typeof input.description === "string" ? input.description : null,
      input: tool.item.input,
      output: tool.item.output,
      isError: tool.item.isError,
      items: [],
    };
    tool.list[tool.list.indexOf(tool.item)] = group;
    tools.set(id, { item: group, list: tool.list });
    groups.set(id, group);
    return group;
  };
  const listFor = (parentId: unknown): TranscriptItem[] =>
    (typeof parentId === "string" ? groupFor(parentId)?.items : undefined) ?? items;

  for (const event of events) {
    const payload = record(event.payload);
    const key = `${event.stepId}:${event.seq}`;
    switch (event.type) {
      case "message":
        if (typeof payload.text === "string" && payload.text.trim()) {
          listFor(payload.parentId).push({ kind: "message", key, text: payload.text });
        }
        break;
      case "tool-call-start": {
        const item = {
          kind: "tool" as const,
          key,
          name: typeof payload.name === "string" ? payload.name : "Tool",
          target: toolTarget(payload.input),
          input: payload.input,
          output: null,
          isError: false,
        };
        const list = listFor(payload.parentId);
        if (typeof payload.id === "string") tools.set(payload.id, { item, list });
        list.push(item);
        break;
      }
      case "subagent-start": {
        const group = typeof payload.id === "string" ? groupFor(payload.id) : undefined;
        if (group) {
          if (typeof payload.agentType === "string") group.agentType = payload.agentType;
          if (typeof payload.description === "string") group.description = payload.description;
        }
        break;
      }
      case "tool-call-end": {
        const item = typeof payload.id === "string" ? tools.get(payload.id)?.item : undefined;
        if (item) {
          item.output = typeof payload.output === "string" ? payload.output : "";
          item.isError = payload.isError === true;
        }
        break;
      }
      case "error":
        items.push({
          kind: "error",
          key,
          message: typeof payload.message === "string" ? payload.message : "The agent failed",
        });
        break;
      case "check.started": {
        const command = typeof payload.command === "string" ? payload.command : "";
        const item = {
          kind: "check" as const,
          key,
          check: { command, exitCode: null, output: "", timedOut: false, running: true },
        };
        checks.set(command, item);
        items.push(item);
        break;
      }
      case "check.finished": {
        const command = typeof payload.command === "string" ? payload.command : "";
        const check = finishedCheck(payload);
        const item = checks.get(command);
        if (item) item.check = check;
        else items.push({ kind: "check", key, check });
        break;
      }
      case "checks.skipped": {
        const files = Array.isArray(payload.files) ? payload.files.length : 0;
        items.push({
          kind: "note",
          key,
          text:
            payload.reason === "docs-only"
              ? `Skipped the checks: this branch changes only documentation (${files} ${files === 1 ? "file" : "files"})`
              : "Skipped the checks: this branch changes no files",
        });
        break;
      }
      case "setup.started":
        items.push({
          kind: "note",
          key,
          text: "Setting up the worktree: dependencies or setup commands changed",
        });
        break;
      case "setup.skipped":
        items.push({
          kind: "note",
          key,
          text: "Skipped setup: dependencies unchanged since the last setup",
        });
        break;
      case "review.diff":
        items.push({ kind: "note", key, text: "Recorded the commit range for this review round" });
        break;
      case "issue.commented":
        items.push({
          kind: "note",
          key,
          text: `Commented on the issue: ${typeof payload.url === "string" ? payload.url : ""}`,
        });
        break;
      case "delivery.follow-up": {
        const title = typeof payload.title === "string" ? payload.title : "";
        items.push({
          kind: "note",
          key,
          text:
            payload.destination === "github-issue"
              ? `Created follow-up "${title}" as an issue: ${typeof payload.url === "string" ? payload.url : ""}`
              : `Added follow-up "${title}" to the backlog`,
        });
        break;
      }
      case "summary.follow-ups-dropped": {
        if (payload.notAList === true) {
          items.push({
            kind: "note",
            key,
            text: "Dropped the summarizer's follow-ups: they were not a list",
          });
          break;
        }
        const dropped = Array.isArray(payload.dropped) ? payload.dropped.map(record) : [];
        const described = dropped.map((entry) => {
          if (entry.reason === "over-limit") {
            const index = typeof entry.index === "number" ? entry.index : 0;
            return `#${index + 1} (over the limit of ${MAX_FOLLOW_UPS})`;
          }
          const title = typeof entry.title === "string" ? entry.title : "";
          const detail = typeof entry.detail === "string" ? entry.detail : "invalid";
          return `"${title}" (${detail})`;
        });
        items.push({
          kind: "note",
          key,
          text: `Dropped ${dropped.length} ${dropped.length === 1 ? "follow-up" : "follow-ups"} the summarizer proposed: ${described.join(", ")}`,
        });
        break;
      }
    }
  }
  return items;
}

export type SubagentStatus = "running" | "done" | "failed" | "stopped";

/** A sub-agent group's status, from its `Agent` call's result and whether the step still runs. */
export function subagentStatus(
  item: Pick<SubagentItem, "output" | "isError">,
  live: boolean,
): SubagentStatus {
  if (item.isError) return "failed";
  if (item.output !== null) return "done";
  return live ? "running" : "stopped";
}

const ACTIVITY_CHARS = 120;

/**
 * What a running step is doing now, from its latest transcript item: a tool
 * call's name and target, a message's first line or an error. Null before
 * the first item. `parentId` scopes it to one agent of the step: left out,
 * every event counts, sub-agents' included; `null`, only the step's own
 * agent's events; a sub-agent's tool call id, only that sub-agent's events.
 */
export function currentActivity(
  events: readonly StepEvent[],
  parentId?: string | null,
): string | null {
  const scoped =
    parentId === undefined
      ? events
      : events.filter((event) => {
          const own = record(event.payload).parentId;
          return parentId === null ? typeof own !== "string" : own === parentId;
        });
  const item = buildTranscript(scoped).at(-1);
  return item ? activityText(item) : null;
}

/** One transcript item as a line of activity; a sub-agent group reads as its latest item. */
function activityText(item: TranscriptItem): string {
  switch (item.kind) {
    case "tool":
      return item.target ? `${item.name} ${item.target}` : item.name;
    case "subagent": {
      const last = item.items.at(-1);
      if (last) return activityText(last);
      return item.target ? `${item.name} ${item.target}` : item.name;
    }
    case "message": {
      const line =
        item.text
          .split("\n")
          .find((l) => l.trim())
          ?.trim() ?? "";
      return line.length > ACTIVITY_CHARS ? `${line.slice(0, ACTIVITY_CHARS - 1)}…` : line;
    }
    case "error":
      return item.message;
    case "check":
      return item.check.command;
    case "note":
      return item.text;
  }
}

/** Model the CLI reported for the step's session, if any. */
export function stepModel(events: readonly StepEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type !== "session") continue;
    const payload = record(event.payload);
    if (typeof payload.model === "string" && payload.model) return payload.model;
  }
  return null;
}

/** Where a step's displayed model comes from. */
export type ModelSource = "reported" | "configured" | "default";

/** Shown when neither the CLI nor the agent names a model. */
export const AUTO_MODEL_LABEL = "Auto";

export const MODEL_SOURCE_HINTS: Record<ModelSource, string> = {
  reported: "Reported by the CLI for this run.",
  configured: "Set on the agent; the CLI hasn't reported it yet.",
  default:
    "Auto: no model set on the agent, so the CLI uses its own default. Choose one in Settings → Agent library.",
};

/**
 * The model a step runs on: the one the CLI reported, else the agent's
 * configured model for the `cli` the step runs on, else null (the CLI's own
 * default).
 */
export function effectiveModel(
  events: readonly StepEvent[] | undefined,
  agent: Pick<Agent, "models"> | undefined,
  cli: AgentCli | null,
): { model: string | null; source: ModelSource } {
  const reported = events ? stepModel(events) : null;
  if (reported) return { model: reported, source: "reported" };
  const configured = cli ? agent?.models[cli] : undefined;
  if (configured) return { model: configured, source: "configured" };
  return { model: null, source: "default" };
}

/** Tooltip for a displayed model: the id, if any, and where it comes from. */
export function modelTitle({
  model,
  source,
}: {
  model: string | null;
  source: ModelSource;
}): string {
  const hint = MODEL_SOURCE_HINTS[source];
  return model ? `${model} — ${hint}` : hint;
}

export type EffortSource = "recorded" | "configured";

export const EFFORT_SOURCE_HINTS: Record<EffortSource, string> = {
  recorded: "Reasoning effort recorded for this run.",
  configured: "Reasoning effort set on the agent.",
};

/**
 * The reasoning effort a step runs at: once started, the effort recorded for
 * its run (null for the CLI default), so a finished step never shows the
 * agent's later edits; before that, the agent's effort for `cli`.
 */
export function effectiveEffort(
  step: Pick<Step, "effort" | "startedAt"> | undefined,
  agent: Pick<Agent, "efforts"> | undefined,
  cli: AgentCli | null,
): { effort: string | null; source: EffortSource } {
  if (step?.startedAt) return { effort: step.effort, source: "recorded" };
  return { effort: (cli ? agent?.efforts[cli] : undefined) ?? null, source: "configured" };
}

/** The effort to show next to a model, or null to show nothing (the CLI default). */
export function effortLabel(effort: string | null | undefined): string | null {
  return effort?.trim() ? effort : null;
}

/** Tooltip for a displayed effort. */
export function effortTitle({ effort, source }: { effort: string; source: EffortSource }): string {
  return `${effort} — ${EFFORT_SOURCE_HINTS[source]}`;
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

export interface CheckRun {
  command: string;
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  /** Started, not finished yet. */
  running: boolean;
}

function finishedCheck(payload: Record<string, unknown>): CheckRun {
  return {
    command: typeof payload.command === "string" ? payload.command : "",
    exitCode: typeof payload.exitCode === "number" ? payload.exitCode : null,
    output: typeof payload.output === "string" ? payload.output : "",
    timedOut: payload.timedOut === true,
    running: false,
  };
}

/** The check commands a Checks step ran, in order, with their outcome. */
export function checkRuns(events: readonly StepEvent[]): CheckRun[] {
  return buildTranscript(events).flatMap((item) => (item.kind === "check" ? [item.check] : []));
}

export type ChecksSkipReason = "no-changes" | "docs-only";

/** Why a Checks step skipped its check commands, or null when it did not. */
export function checksSkipReason(events: readonly StepEvent[]): ChecksSkipReason | null {
  const event = events.filter((e) => e.type === "checks.skipped").at(-1);
  if (!event) return null;
  return record(event.payload).reason === "docs-only" ? "docs-only" : "no-changes";
}

export const checkPassed = (check: CheckRun) => !check.running && check.exitCode === 0;

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

/** A rebase onto main that stopped on conflicts the implementer resolves. */
export interface DeliveryConflict {
  branch: string;
  into: string;
  files: string[];
}

/** The rebase conflicts a delivery step handed to the implementer, in order. */
export function deliveryConflicts(events: readonly StepEvent[]): DeliveryConflict[] {
  return events.flatMap((event) => {
    if (event.type !== "delivery.conflict") return [];
    const payload = record(event.payload);
    return [
      {
        branch: typeof payload.branch === "string" ? payload.branch : "",
        into: typeof payload.into === "string" ? payload.into : "",
        files: Array.isArray(payload.files)
          ? payload.files.filter((f): f is string => typeof f === "string")
          : [],
      },
    ];
  });
}

/** The pull request a delivery opened, from its last `open-pr` outcome. */
export function pullRequestUrl(events: readonly StepEvent[]): string | undefined {
  return events
    .flatMap((event) => {
      if (event.type !== "delivery.done") return [];
      const payload = record(event.payload);
      if (payload.action !== "open-pr" || typeof payload.detail !== "string") return [];
      return /^https?:\/\/\S+$/.test(payload.detail) ? [payload.detail] : [];
    })
    .at(-1);
}

/** A follow-up a delivery created as a GitHub issue. */
export interface FollowUpIssue {
  title: string;
  url: string;
}

/** The follow-ups a delivery created as GitHub issues, in order. */
export function followUpIssues(events: readonly StepEvent[]): FollowUpIssue[] {
  return events.flatMap((event) => {
    if (event.type !== "delivery.follow-up") return [];
    const payload = record(event.payload);
    if (payload.destination !== "github-issue" || typeof payload.url !== "string") return [];
    return [{ title: typeof payload.title === "string" ? payload.title : "", url: payload.url }];
  });
}

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

export interface DiffLine {
  kind: "hunk" | "add" | "del" | "ctx";
  text: string;
  /**
   * Line number in the new file (old file for deletions); null for hunk
   * headers and for lines under an unnumbered hunk header.
   */
  line: number | null;
}

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

/** Splits a unified diff (`git diff`) into files with numbered lines. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const match = / b\/(.+)$/.exec(raw);
      file = { path: match?.[1] ?? raw.slice(11), additions: 0, deletions: 0, lines: [] };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith("+++ ")) {
      const path = raw.slice(4).replace(/^b\//, "");
      if (path !== "/dev/null") file.path = path;
      continue;
    }
    if (
      raw.startsWith("--- ") ||
      /^(index|new file|deleted file|similarity|rename|old mode|new mode|Binary)/.test(raw)
    ) {
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      file.lines.push({ kind: "hunk", text: raw, line: null });
    } else if (raw.startsWith("+")) {
      file.additions += 1;
      file.lines.push({ kind: "add", text: raw.slice(1), line: newLine++ });
    } else if (raw.startsWith("-")) {
      file.deletions += 1;
      file.lines.push({ kind: "del", text: raw.slice(1), line: oldLine++ });
    } else if (raw.startsWith(" ") || (raw === "" && file.lines.length > 0)) {
      file.lines.push({ kind: "ctx", text: raw.slice(1), line: newLine++ });
      oldLine++;
    }
  }
  // A trailing empty line from the split is not context.
  for (const f of files) {
    const last = f.lines.at(-1);
    if (last?.kind === "ctx" && last.text === "") f.lines.pop();
  }
  return files;
}

/**
 * Numbers the lines of bare hunks, such as GitHub's `diff_hunk` or a
 * reviewer's suggested fix, by their first character only: a deleted `-- x`
 * or added `++ x` is not a file header here. Every `@@` line starts a hunk
 * and is emitted; one without line numbers (`@@ ... @@`) leaves its lines
 * unnumbered. A `diff ` line ends the hunk, so file headers up to the next
 * `@@` are ignored, as is text before the first one. Other stray lines inside
 * a hunk are skipped without moving the numbering.
 */
export function parseHunk(text: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let inHunk = false;
  let numbered = false;
  let oldLine = 0;
  let newLine = 0;
  const at = (n: number) => (numbered ? n : null);
  for (const raw of text.split("\n")) {
    if (raw.startsWith("@@")) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      inHunk = true;
      numbered = header !== null;
      oldLine = Number(header?.[1] ?? 0);
      newLine = Number(header?.[2] ?? 0);
      lines.push({ kind: "hunk", text: raw, line: null });
    } else if (raw.startsWith("diff ")) {
      inHunk = false;
    } else if (!inHunk) {
      continue;
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", text: raw.slice(1), line: at(newLine) });
      if (numbered) newLine++;
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", text: raw.slice(1), line: at(oldLine) });
      if (numbered) oldLine++;
    } else if (raw.startsWith(" ") || raw === "") {
      lines.push({ kind: "ctx", text: raw.slice(1), line: at(newLine) });
      if (numbered) {
        newLine++;
        oldLine++;
      }
    }
  }
  // A trailing empty line from the split is not context.
  const last = lines.at(-1);
  if (last?.kind === "ctx" && last.text === "") lines.pop();
  return lines;
}

export function diffStat(files: readonly DiffFile[]): { additions: number; deletions: number } {
  return files.reduce(
    (sum, f) => ({
      additions: sum.additions + f.additions,
      deletions: sum.deletions + f.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}

/** One hunk of a file's diff, as the step-through shows and comments on it. */
export interface DiffHunk {
  path: string;
  /** 0-based within its file. */
  index: number;
  /** The hunk header, then its lines. */
  lines: DiffLine[];
  /** Its lines in the new file; null when it only deletes from an emptied file. */
  lineStart: number | null;
  lineEnd: number | null;
  /** The hunk as unified-diff text, header included. */
  text: string;
}

const DIFF_PREFIX: Record<DiffLine["kind"], string> = { hunk: "", add: "+", del: "-", ctx: " " };

/**
 * Splits parsed files into their hunks. A hunk's range spans its added and
 * context lines; one that only deletes points at the line its header names.
 * Files without hunks (binary, mode-only) are skipped.
 */
export function splitHunks(files: readonly DiffFile[]): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  for (const file of files) {
    let index = 0;
    let current: DiffLine[] | undefined;
    const close = () => {
      if (!current) return;
      const [header, ...body] = current;
      const kept = body.filter((l) => l.kind !== "del").map((l) => l.line!);
      let lineStart: number | null = null;
      let lineEnd: number | null = null;
      if (kept.length > 0) {
        lineStart = Math.min(...kept);
        lineEnd = Math.max(...kept);
      } else {
        const start = Number(/^@@ -\S+ \+(\d+)/.exec(header!.text)?.[1] ?? 0);
        if (start > 0) lineStart = lineEnd = start;
      }
      hunks.push({
        path: file.path,
        index: index++,
        lines: current,
        lineStart,
        lineEnd,
        text: current.map((l) => `${DIFF_PREFIX[l.kind]}${l.text}`).join("\n"),
      });
    };
    for (const line of file.lines) {
      if (line.kind === "hunk") {
        close();
        current = [line];
      } else {
        current?.push(line);
      }
    }
    close();
  }
  return hunks;
}

/** A repo-relative path as core and the GitHub integration compare them. */
function normalizeFindingPath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "");
}

/**
 * The findings that point at a hunk, most severe first: same file and an
 * overlapping line range, or no line at all on the file's first hunk. Pass
 * visible findings, so merged duplicates stay out.
 */
export function hunkFindings(
  hunk: Pick<DiffHunk, "path" | "index" | "lineStart" | "lineEnd">,
  findings: readonly Finding[],
): Finding[] {
  const path = normalizeFindingPath(hunk.path);
  const matches = findings.filter((f) => {
    if (f.file === null || normalizeFindingPath(f.file) !== path) return false;
    if (f.lineStart === null) return hunk.index === 0;
    if (hunk.lineStart === null) return false;
    const end = f.lineEnd ?? f.lineStart;
    const hunkEnd = hunk.lineEnd ?? hunk.lineStart;
    return f.lineStart <= hunkEnd && end >= hunk.lineStart;
  });
  return sortFindings(matches);
}

/** A file's findings as the file-by-file diff shows them inline. */
export interface InlineFindings {
  /** Shown above the file's diff, most severe first. */
  fileLevel: Finding[];
  /** Shown after the line at that index in `file.lines`, most severe first. */
  afterLine: Map<number, Finding[]>;
}

/**
 * Places a file's findings in its diff, the way GitHub places review
 * comments. Findings on other files are skipped. One without a line is
 * file-level. Otherwise it goes after the last added or context line in its
 * range (`lineStart` to `lineEnd`), so at its end line; deleted lines carry
 * old-file numbers and never anchor one. One whose range touches no diff line
 * is file-level too, where its location still shows where it points.
 */
export function inlineFindings(
  file: Pick<DiffFile, "path" | "lines">,
  findings: readonly Finding[],
): InlineFindings {
  const path = normalizeFindingPath(file.path);
  const fileLevel: Finding[] = [];
  const afterLine = new Map<number, Finding[]>();
  for (const f of findings) {
    if (f.file === null || normalizeFindingPath(f.file) !== path) continue;
    if (f.lineStart === null) {
      fileLevel.push(f);
      continue;
    }
    const start = f.lineStart;
    const end = f.lineEnd ?? f.lineStart;
    const anchor = file.lines.findLastIndex(
      (l) =>
        (l.kind === "add" || l.kind === "ctx") &&
        l.line !== null &&
        l.line >= start &&
        l.line <= end,
    );
    if (anchor === -1) {
      fileLevel.push(f);
    } else {
      afterLine.set(anchor, [...(afterLine.get(anchor) ?? []), f]);
    }
  }
  for (const [index, list] of afterLine) afterLine.set(index, sortFindings(list));
  return { fileLevel: sortFindings(fileLevel), afterLine };
}

/** How many findings point at no file in the diff: none at all, or one it does not touch. */
export function findingsOffDiff(
  files: readonly Pick<DiffFile, "path">[],
  findings: readonly Finding[],
): number {
  const paths = new Set(files.map((f) => normalizeFindingPath(f.path)));
  return findings.filter((f) => f.file === null || !paths.has(normalizeFindingPath(f.file))).length;
}

/** Lines of context an excerpt keeps around a finding's lines, within their hunk. */
export const EXCERPT_CONTEXT = 3;
/** The most lines a finding's excerpt shows, hunk headers included. */
export const EXCERPT_MAX_LINES = 60;

/** The code a finding points at, cut from the branch diff. */
export interface FindingExcerpt {
  /** Each touched hunk's header, then its slice around the finding's lines. */
  lines: DiffLine[];
  /** Indices in `lines` of the finding's own lines. */
  marked: Set<number>;
}

/**
 * The diff around the lines a finding points at, for showing next to it.
 * Like `inlineFindings`, only added and context lines match its range;
 * deleted lines carry old-file numbers. Each hunk with a match gives its
 * header and the lines from `EXCERPT_CONTEXT` before its first match to as
 * many after its last, clamped to the hunk and keeping deleted lines in
 * between; the whole stops at `EXCERPT_MAX_LINES`. Null when the finding has
 * no file or line, its file or lines are not in the diff, or it is fixed (the
 * diff then holds the fix, which no longer matches the reported lines).
 */
export function findingExcerpt(
  files: readonly Pick<DiffFile, "path" | "lines">[],
  finding: Pick<Finding, "file" | "lineStart" | "lineEnd" | "status">,
): FindingExcerpt | null {
  if (finding.status === "fixed" || finding.file === null || finding.lineStart === null) {
    return null;
  }
  const path = normalizeFindingPath(finding.file);
  const file = files.find((f) => normalizeFindingPath(f.path) === path);
  if (!file) return null;
  const start = finding.lineStart;
  const end = finding.lineEnd ?? finding.lineStart;
  const matches = (l: DiffLine) =>
    (l.kind === "add" || l.kind === "ctx") && l.line !== null && l.line >= start && l.line <= end;

  const lines: DiffLine[] = [];
  const marked = new Set<number>();
  const hunkStarts = file.lines.flatMap((l, i) => (l.kind === "hunk" ? [i] : []));
  for (const [h, headerIndex] of hunkStarts.entries()) {
    const bodyStart = headerIndex + 1;
    const bodyEnd = hunkStarts[h + 1] ?? file.lines.length;
    const body = file.lines.slice(bodyStart, bodyEnd);
    const first = body.findIndex(matches);
    if (first === -1) continue;
    const last = body.findLastIndex(matches);
    const from = Math.max(0, first - EXCERPT_CONTEXT);
    const to = Math.min(body.length, last + EXCERPT_CONTEXT + 1);
    lines.push(file.lines[headerIndex]!);
    for (const line of body.slice(from, to)) {
      if (matches(line)) marked.add(lines.length);
      lines.push(line);
    }
  }
  if (lines.length === 0) return null;
  if (lines.length > EXCERPT_MAX_LINES) {
    lines.length = EXCERPT_MAX_LINES;
    for (const i of marked) if (i >= EXCERPT_MAX_LINES) marked.delete(i);
  }
  return { lines, marked };
}

/**
 * The PR's review threads on a hunk, oldest first: a current thread when one
 * of its lines is on the hunk's side (added and context lines for `RIGHT`,
 * deleted lines for `LEFT`); an outdated one, which has no current line, on
 * its file's first hunk.
 */
export function hunkThreads(
  hunk: Pick<DiffHunk, "path" | "index" | "lines">,
  threads: readonly PullRequestThread[],
): PullRequestThread[] {
  const path = normalizeFindingPath(hunk.path);
  return threads.filter((t) => {
    if (normalizeFindingPath(t.path) !== path) return false;
    if (t.outdated || t.line === null) return hunk.index === 0;
    const end = t.line;
    const start = Math.min(t.startLine ?? end, end);
    return hunk.lines.some(
      (l) =>
        l.line !== null &&
        (t.side === "LEFT" ? l.kind === "del" : l.kind === "add" || l.kind === "ctx") &&
        l.line >= start &&
        l.line <= end,
    );
  });
}

/** How many of the PR's review threads land on none of the hunks. */
export function unplacedThreads(
  hunks: readonly Pick<DiffHunk, "path" | "index" | "lines">[],
  threads: readonly PullRequestThread[],
): number {
  const placed = new Set(hunks.flatMap((h) => hunkThreads(h, threads).map((t) => t.id)));
  return threads.filter((t) => !placed.has(t.id)).length;
}

/** Whether a suggested fix is a diff (rendered as one) rather than prose. */
export function looksLikeDiff(text: string): boolean {
  return /^(diff --git |@@ |--- )/m.test(text);
}

// ---------------------------------------------------------------------------
// Finish
// ---------------------------------------------------------------------------

export interface ActionCopy {
  title: string;
  /** Where it goes, in mono. */
  target: string;
  /** What is sent, verbatim (comment or PR body). */
  body?: string;
}

/** The actions of the pull request route, the alternative to a free-text task's local merge. */
const PR_ROUTE: readonly DeliveryTarget[] = ["push-branch", "open-pr"];

/**
 * The actions ticked when the finish pane opens: every offered one not done
 * yet, except that the local merge, when offered, wins over the PR route.
 */
export function initialTicks(plan: DeliveryPlan): Set<DeliveryTarget> {
  const done = new Set(plan.completed);
  const kinds = plan.actions.map((a) => a.kind).filter((k) => !done.has(k));
  const merging = kinds.includes("merge-main");
  return new Set(kinds.filter((k) => !(merging && PR_ROUTE.includes(k))));
}

/**
 * Ticks or unticks `kind`, keeping the local merge and the PR route exclusive:
 * either route unticks the other, a PR ticks the push it needs, and unticking
 * the push unticks the PR.
 */
export function toggleTick(
  ticked: ReadonlySet<DeliveryTarget>,
  kind: DeliveryTarget,
  on: boolean,
  offeredKinds: readonly DeliveryTarget[],
): Set<DeliveryTarget> {
  const next = new Set(ticked);
  if (!on) {
    next.delete(kind);
    if (kind === "push-branch") next.delete("open-pr");
    return next;
  }
  next.add(kind);
  if (kind === "merge-main") {
    for (const k of PR_ROUTE) next.delete(k);
  } else if (PR_ROUTE.includes(kind)) {
    next.delete("merge-main");
    if (kind === "open-pr" && offeredKinds.includes("push-branch")) next.add("push-branch");
  }
  return next;
}

/**
 * Names a delivery action exactly: what is sent, and where. `picked` counts
 * the findings (`pr-review`) or follow-ups (`create-tasks`) the user picked;
 * `approve` names a `pr-review` the user submits as an approval; `issues`
 * counts the picked follow-ups sent as GitHub issues rather than to the backlog.
 */
export function deliveryActionCopy(
  action: DeliveryAction,
  picked: number,
  approve = false,
  issues = 0,
): ActionCopy {
  switch (action.kind) {
    case "push-branch":
      return {
        title: "Push branch",
        target: action.from
          ? `${action.from} as ${action.branch} → ${action.remote}`
          : `${action.branch} → ${action.remote}`,
      };
    case "open-pr":
      return {
        title: `Open pull request: ${action.title}`,
        target: `${action.host}/${action.owner}/${action.repo} · ${action.base} ← ${action.head}`,
        body: action.body,
      };
    case "pr-comment":
      return { title: "Comment on the pull request", target: action.url, body: action.body };
    case "jira-comment":
      return {
        title: `Comment on ${action.key}`,
        target: action.url ?? action.key,
        body: action.body,
      };
    case "issue-comment":
      return { title: "Comment on the issue", target: action.url, body: action.body };
    case "merge-main":
      return {
        title: `Merge into local ${action.into}`,
        target: `rebase ${action.branch} onto ${action.into}, then fast-forward. Never pushed.`,
      };
    case "pr-review": {
      const comments = `${picked} ${picked === 1 ? "comment" : "comments"}`;
      if (approve) {
        return {
          title: picked === 0 ? "Approve the pull request" : `Approve with ${comments}`,
          target: action.url,
        };
      }
      return { title: `Post review with ${comments}`, target: action.url };
    }
    case "create-tasks": {
      const repos = [...new Set(action.items.map((item) => item.repoName))];
      const title = `Create ${picked} follow-up ${picked === 1 ? "task" : "tasks"}`;
      if (issues === 0) return { title, target: `waiting in the backlog of ${repos.join(", ")}` };
      const slugs = [
        ...new Set(
          action.items.flatMap((item) =>
            item.issueTarget ? [`${item.issueTarget.owner}/${item.issueTarget.repo}`] : [],
          ),
        ),
      ];
      const backlog = picked - issues;
      const asIssues = `${issues} as GitHub ${issues === 1 ? "issue" : "issues"} in ${slugs.join(", ")}`;
      return {
        title,
        target:
          backlog > 0 ? `${backlog} to the backlog of ${repos.join(", ")}, ${asIssues}` : asIssues,
      };
    }
  }
}

/** The draft a new GitHub issue task offers to post on the issue when work starts. */
export const START_COMMENT_DRAFT = "Work on this issue has started in blackwall.";

/**
 * The draft plan-approval comment for a GitHub issue task: one sentence naming
 * the branch work goes on. The plan stays in blackwall.
 */
export function planApprovalComment(task: Pick<Task, "branch">): string {
  const branch = task.branch ? ` on branch \`${task.branch}\`` : "";
  return `The plan is approved. Implementation is starting${branch}.`;
}

/**
 * `merge-main` and `create-tasks` stay on the machine; every other action
 * leaves it. A `create-tasks` follow-up the user sends as a GitHub issue does
 * leave it, which its row's destination shows.
 */
export const isOutbound = (action: DeliveryAction) =>
  action.kind !== "merge-main" && action.kind !== "create-tasks";

// ---------------------------------------------------------------------------
// New task form
// ---------------------------------------------------------------------------

/** A Jira key typed or pasted as an issue link: `ABC-123`, or `https://x.atlassian.net/browse/ABC-123`. */
export function parseJiraInput(text: string): { key: string; url: string | null } | null {
  const value = text.trim();
  const key = value.toUpperCase();
  if (JIRA_KEY_PATTERN.test(key)) return { key, url: null };
  try {
    const url = new URL(value);
    const match =
      /\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)/.exec(url.pathname) ??
      /[?&]selectedIssue=([A-Za-z][A-Za-z0-9_]*-\d+)/.exec(url.search);
    if (!match) return null;
    return { key: match[1]!.toUpperCase(), url: `${url.protocol}//${url.host}` };
  } catch {
    return null;
  }
}

/** The Jira site a key or issue link belongs to: the link's host, or the only Jira connection. */
export function jiraConnectionId(
  url: string | null,
  connections: readonly Pick<ConnectionView, "id" | "kind" | "baseUrl">[],
): string | null {
  const jira = connections.filter((c) => c.kind === "jira");
  if (url) {
    const host = new URL(url).host;
    return jira.find((c) => new URL(c.baseUrl).host === host)?.id ?? null;
  }
  return jira.length === 1 ? jira[0]!.id : null;
}

/** The draft key the hand-opened New task form keeps its input under. */
export const NEW_TASK_DRAFT_KEY = "new-task";

/**
 * The New task form's input, kept as a draft until the task is created.
 * `roles` holds only the roles changed on the form, so the rest follow the
 * role defaults as they are when the form opens again.
 */
export interface NewTaskDraft {
  kindChoice: OriginKind | null;
  jiraText: string;
  prUrl: string;
  issueUrl: string;
  startCommentOn: boolean;
  startComment: string;
  mode: PrMode;
  chosenRepo: string | null;
  freeText: string;
  title: string;
  dependsOn: string[];
  referencePick: { repoId: string; ids: string[] } | null;
  roles: RoleAgents;
  agentClis: AgentClis;
  triageMode: TriageMode;
  /** "Work in the repo folder" as ticked by the user; null follows the repo's default. */
  inRepoChoice: boolean | null;
}

/** The roles in `roles` that differ from `defaults`; `{ ...defaults, ...overrides }` gives `roles` back. */
export function roleOverrides(roles: RoleAgents, defaults: RoleAgents): RoleAgents {
  const overrides: Record<string, unknown> = {};
  for (const role of AGENT_ROLES) {
    if (roles[role] === undefined) continue;
    if (JSON.stringify(roles[role]) !== JSON.stringify(defaults[role])) {
      overrides[role] = roles[role];
    }
  }
  return overrides as RoleAgents;
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

/** A kept New task draft, or undefined when anything in it is malformed. */
export function parseNewTaskDraft(raw: unknown): NewTaskDraft | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const d = raw as Record<string, unknown>;
  const text = ["jiraText", "prUrl", "issueUrl", "startComment", "freeText", "title"] as const;
  if (!text.every((field) => typeof d[field] === "string")) return undefined;
  if (d.kindChoice !== null && !ORIGIN_KINDS.includes(d.kindChoice as OriginKind)) {
    return undefined;
  }
  if (typeof d.startCommentOn !== "boolean") return undefined;
  // Drafts kept before the choice existed have none.
  const inRepoChoice = d.inRepoChoice ?? null;
  if (inRepoChoice !== null && typeof inRepoChoice !== "boolean") return undefined;
  if (!PR_MODES.includes(d.mode as PrMode)) return undefined;
  if (!TRIAGE_MODES.includes(d.triageMode as TriageMode)) return undefined;
  if (d.chosenRepo !== null && typeof d.chosenRepo !== "string") return undefined;
  if (!isStringArray(d.dependsOn)) return undefined;
  const pick = d.referencePick as Record<string, unknown> | null;
  if (
    pick !== null &&
    (typeof pick !== "object" || typeof pick.repoId !== "string" || !isStringArray(pick.ids))
  ) {
    return undefined;
  }
  const roles = roleAgentsSchema.safeParse(d.roles);
  const agentClis = agentClisSchema.safeParse(d.agentClis);
  if (!roles.success || !agentClis.success) return undefined;
  return {
    kindChoice: d.kindChoice as OriginKind | null,
    jiraText: d.jiraText as string,
    prUrl: d.prUrl as string,
    issueUrl: d.issueUrl as string,
    startCommentOn: d.startCommentOn,
    startComment: d.startComment as string,
    mode: d.mode as PrMode,
    chosenRepo: d.chosenRepo,
    freeText: d.freeText as string,
    title: d.title as string,
    dependsOn: d.dependsOn,
    referencePick: pick && { repoId: pick.repoId as string, ids: pick.ids as string[] },
    roles: roles.data,
    agentClis: agentClis.data,
    triageMode: d.triageMode as TriageMode,
    inRepoChoice,
  };
}

/** Whether a New task draft holds nothing beyond the fresh form's defaults. */
export function isNewTaskDraftEmpty(draft: NewTaskDraft): boolean {
  return (
    [draft.jiraText, draft.prUrl, draft.issueUrl, draft.freeText, draft.title].every(
      (text) => !text.trim(),
    ) &&
    draft.kindChoice === null &&
    draft.chosenRepo === null &&
    draft.referencePick === null &&
    draft.dependsOn.length === 0 &&
    !draft.startCommentOn &&
    draft.mode === "review" &&
    draft.triageMode === "intervene" &&
    draft.inRepoChoice === null &&
    Object.keys(draft.agentClis).length === 0 &&
    Object.keys(draft.roles).length === 0
  );
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const SEVERITY_LABELS: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** Web link for the task's origin: the PR or GitHub issue, or the Jira issue when its site is known. */
export function originUrl(
  task: Pick<Task, "origin">,
  connections: readonly ConnectionView[],
): string | null {
  const { origin } = task;
  if (origin.kind === "github-pr" || origin.kind === "github-issue") return origin.url;
  if (origin.kind !== "jira-issue") return null;
  const jira = connections.filter((c) => c.kind === "jira");
  const site = origin.connectionId
    ? jira.find((c) => c.id === origin.connectionId)
    : jira.length === 1
      ? jira[0]
      : undefined;
  return site ? `${site.baseUrl.replace(/\/+$/, "")}/browse/${origin.key}` : null;
}

export const STAGE_LABELS: Record<Stage, string> = {
  inform: "Inform",
  "plan-review": "Plan review",
  implement: "Implement",
  checks: "Checks",
  "code-review": "Code review",
  aggregate: "Aggregate",
  summarize: "Summarize",
};

/** Why a needs-you task waits, as the inbox card says it. */
export const GATE_REASONS: Record<Gate, string> = {
  questions: "Questions need your decision",
  "plan-approval": "Plan ready for approval",
  triage: "Findings ready for triage",
  escalation: "Review loop hit the round cap",
  finish: "Ready to finish",
};

/** Why a done task with failed CI needs the user, as the inbox card says it. */
export const CI_FAILED_REASON = "CI failed";

/** The agent ids a task uses, every role, without duplicates. */
export function taskAgentIds(agents: RoleAgents): string[] {
  return [
    ...new Set([
      agents.planner,
      ...(agents.planReviewers ?? []),
      agents.implementer,
      ...(agents.codeReviewers ?? []),
      agents.summarizer,
    ]),
  ].filter((id): id is string => id !== undefined);
}

// ---------------------------------------------------------------------------
// Runs and steps
// ---------------------------------------------------------------------------

/** The review loop's current fix round: the highest round any step of the run reached. */
export function currentRound(steps: readonly Pick<Step, "round">[]): number {
  return steps.reduce((max, s) => Math.max(max, s.round), 0);
}

/** The most recent step of a stage, or undefined when the stage has not run. */
export function latestStep<S extends Pick<Step, "stage">>(
  steps: readonly S[],
  stage: Stage,
): S | undefined {
  return steps.findLast((s) => s.stage === stage);
}

/** The most recent harness step (no agent) of a stage, e.g. the delivery at finish. */
export function latestHarnessStep<S extends Pick<Step, "stage" | "agentId">>(
  steps: readonly S[],
  stage: Stage,
): S | undefined {
  return steps.findLast((s) => s.stage === stage && s.agentId === null);
}

/** The step to show first in Agent output: the running one, else the latest. */
export function defaultStepId(steps: readonly Pick<Step, "id" | "status">[]): string | null {
  return (steps.findLast((s) => s.status === "running") ?? steps.at(-1))?.id ?? null;
}

/** Grill questions answered by the planner, by the user, and still open for the user. */
export function grillCounts(questions: readonly GrillQuestion[]): {
  byPlanner: number;
  byUser: number;
  open: number;
} {
  return {
    byPlanner: questions.filter((q) => q.answeredBy === "agent").length,
    byUser: questions.filter((q) => q.answeredBy === "user").length,
    open: openQuestionCount(questions),
  };
}

/** The confirm button's label at finish: names how many actions go out. */
export function confirmLabel(count: number): string {
  if (count === 0) return "Keep local, mark done";
  return `Confirm and send ${count} ${count === 1 ? "action" : "actions"}`;
}

/** A finish gate is busy while its answer is in flight or the task is delivering; its controls are locked. */
export function finishBusy(task: Pick<Task, "delivering">, pending: boolean): boolean {
  return pending || task.delivering;
}

/** The distinct CLIs a task's agents run on, for the inbox card's agent tiles. */
export function agentClis(task: Pick<Task, "agents" | "cli" | "agentClis">): AgentCli[] {
  return [...new Set(taskAgentIds(task.agents).map((id) => agentCliFor(task, id)))];
}

/** The distinct CLIs a backlog item's agents would run on in a repo whose default is `repoCli`. */
export function backlogAgentClis(
  roles: RoleAgents,
  overrides: AgentClis,
  repoCli: AgentCli,
): AgentCli[] {
  return agentClis({ agents: roles, cli: repoCli, agentClis: overrides });
}

/**
 * The per-agent CLI choices that still matter: those for agents still chosen
 * that differ from the default `cli`. Stored choices are kept when the repo
 * changes, so switching back brings them back.
 */
export function activeOverrides(
  overrides: AgentClis,
  cli: AgentCli,
  chosenIds: readonly string[],
): AgentClis {
  const chosen = new Set(chosenIds);
  return Object.fromEntries(
    Object.entries(overrides).filter(([id, value]) => chosen.has(id) && value !== cli),
  );
}
