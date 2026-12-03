import {
  AGENT_CLIS,
  MAX_TITLE_CHARS,
  SEVERITIES,
  type Agent,
  type AgentCli,
  type BacklogItem,
  type Gate,
  type GrillQuestion,
  type Memory,
  type PermissionProfile,
  type Repo,
  type Stage,
  type Task,
  type TaskStatus,
} from "@blackwall/shared";
import { SUBAGENT_CLIS, SUBAGENT_NAME, subagentTool } from "./subagents.js";

const WORKSPACE_RULES: Record<PermissionProfile, string> = {
  "read-only": [
    "You work in a git worktree: the current directory. Stay inside it.",
    "You are read-only. Do not create, edit or delete files.",
    "You may read and search files and run `git diff`, `git log`, `git show` and `git status`.",
  ].join("\n"),
  implement: [
    "You work in a git worktree: the current directory. Stay inside it.",
    "You may edit files and run shell commands such as builds and tests.",
    "Do not commit, push, fetch or touch git remotes, and do not use `gh`: the harness commits and delivers your work.",
    "You may save files that help a reviewer to `.blackwall/artifacts/`: screenshots (PNG, JPEG, GIF or WebP) when the task changes something visual and you can render it with the repo's own tooling, notes or reports as Markdown, logs, generated code or archives. They show in the task's Artifacts tab and are never committed.",
  ].join("\n"),
};

/** The workspace rules for a permission profile, one rule per line. */
export function workspaceRules(profile: PermissionProfile): string {
  return WORKSPACE_RULES[profile];
}

/** Another registered repo an agent may read: its name and the absolute path of its folder. */
export interface ReferenceRepoPrompt {
  name: string;
  path: string;
}

/**
 * Where the reference repos are and how to use them; empty without any. Only
 * read-only agents and the chat get them.
 */
export function referenceReposSection(referenceRepos: readonly ReferenceRepoPrompt[]): string {
  if (referenceRepos.length === 0) return "";
  return [
    "## Reference repos",
    "",
    ...referenceRepos.map(({ name, path }) => `- ${name}: ${path}`),
    "",
    "You may read and search these folders. They are read-only, and git commands do not work on them.",
    "Cite their files as `<name>/<path>`.",
  ].join("\n");
}

/** The sections every plan has, in order, as `## <section>` headings. */
export const PLAN_SECTIONS = [
  "Summary",
  "Goal",
  "Approach",
  "Changes",
  "Risks",
  "Verification",
] as const;

/**
 * The plan output contract, injected for the planner and plan reviewers: the
 * markdown shape every plan follows, so reviewers and the implementer can find
 * their way around it.
 */
export function planContract(): string {
  return [
    "## Plan output contract",
    "",
    "A plan is markdown with exactly these second-level headings, in this order:",
    "",
    "- `## Summary`: a short plain-language summary for the human who approves the plan: 2–5 sentences or bullets on what changes, why, and anything they should decide or watch out for. No file paths, code identifiers or jargon.",
    "- `## Goal`: what the change achieves and for whom, in one or two sentences.",
    "- `## Approach`: the design, the decisions taken and why; name the existing code it builds on.",
    "- `## Changes`: one bullet per file to add, change or delete: `` `path/to/file` `` and what changes there.",
    "- `## Risks`: assumptions, edge cases and what could break; write `None known.` when there are none.",
    "- `## Verification`: the tests to add or update and the commands that prove the change works.",
    "",
    "Use repo-relative paths. Keep it concrete enough that another engineer could implement it without asking.",
    "When you write a plan, reply with the plan only: no preamble and no closing remarks.",
    "When a JSON reply carries a plan (a `plan` field), that field holds the full plan in this shape.",
  ].join("\n");
}

/** The plan sections a plan lacks, by {@link PLAN_SECTIONS} heading. Empty when it follows the contract. */
export function missingPlanSections(plan: string): string[] {
  const headings = new Set(
    [...plan.matchAll(/^##[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)].map(([, h = ""]) => h.toLowerCase()),
  );
  return PLAN_SECTIONS.filter((s) => !headings.has(s.toLowerCase()));
}

/**
 * The questions output contract, injected for plan review: how reviewers ask
 * grill questions (and route them to the user with `needsHuman`), and how the
 * planner answers them.
 */
export function questionsContract(): string {
  return [
    "## Questions output contract",
    "",
    "Plan review is a grill: reviewers ask questions, the planner answers them and revises the plan.",
    "",
    "Reviewers reply with one JSON object listing their questions:",
    "",
    "```json",
    '{ "questions": [{ "question": "<one specific question>", "needsHuman": false }] }',
    "```",
    "",
    "- One question per entry, answerable in a few sentences. Quote the part of the plan it is about.",
    "- Ask only what would change the plan. Never repeat a question already answered.",
    "- `needsHuman: true` only for decisions the repository cannot settle: product behaviour, scope, priorities, trade-offs the user owns.",
    "  Anything the code, tests or docs can answer is `needsHuman: false`; the planner answers it.",
    '- Reply `{ "questions": [] }` when the plan is ready to implement.',
    "",
    "The planner replies with one JSON object answering the numbered questions and carrying the revised plan:",
    "",
    "```json",
    '{ "answers": [{ "question": 1, "answer": "<answer, or null>" }], "plan": "<the full revised plan>" }',
    "```",
    "",
    "- Answer from the repository and cite the files you relied on.",
    "- Answer `null` when only the user can decide. Never guess a product or scope decision.",
  ].join("\n");
}

/**
 * The findings output contract, injected into every code reviewer's prompt
 * together with the current tag list.
 */
export function findingsContract(tags: readonly string[]): string {
  const tagList = tags.length > 0 ? tags.map((t) => `\`${t}\``).join(", ") : "(none defined)";
  return [
    "## Findings output contract",
    "",
    "Review only the changes in this round's diff. Report each problem as one finding.",
    "Your final answer is one JSON object of this shape:",
    "",
    "```json",
    "{",
    '  "findings": [',
    "    {",
    `      "severity": "${SEVERITIES.join('" | "')}",`,
    '      "tags": ["<one or more tags from the list below>"],',
    '      "file": "<repo-relative path, or null when not tied to a file>",',
    '      "lineStart": <first line, or null>,',
    '      "lineEnd": <last line, or null>,',
    '      "title": "<one-line summary>",',
    '      "explanation": "<what is wrong and why it matters>",',
    '      "suggestedFix": "<how to fix it, or null>"',
    "    }",
    "  ]",
    "}",
    "```",
    "",
    "Severity: `critical` and `high` block the change until fixed; use them only for real defects",
    "(broken behaviour, security holes, data loss). `medium` and `low` are reported in the summary.",
    "Line numbers refer to the file after the change.",
    "Point `file`, `lineStart` and `lineEnd` at the changed lines the finding is about, so the",
    "app can show that code next to it. For general observations not tied to particular lines,",
    "`lineStart` and `lineEnd` must be null (and `file` too when no single file is meant).",
    'Return `{ "findings": [] }` when you find nothing worth reporting.',
    "",
    "The `explanation` is markdown. For a `critical` or `high` finding whose problem is clearer",
    "drawn (a data or control flow, a race, a trust boundary), it may end with one ```mermaid",
    "fenced block: plain Mermaid syntax with an `accTitle:` line, no `%%{init}%%`, `click` or",
    "styling, under 10 KB. Add one only when it makes the problem clearer. Never use SVG:",
    "findings are posted to GitHub, which renders Mermaid but not SVG.",
    "",
    `Tags (use only these): ${tagList}`,
  ].join("\n");
}

export interface SystemPromptContext {
  agent: Pick<Agent, "prompt">;
  stage: Stage;
  profile: PermissionProfile;
  /** The CLI the agent runs on: agents on a CLI with the worker get the sub-agent guide. */
  cli: AgentCli;
  /** Current finding tags, in display order. */
  tags: readonly string[];
  /** Other repos the agent may read; used only for the read-only profile. */
  referenceRepos?: readonly ReferenceRepoPrompt[];
}

/** The output contracts a stage's agents follow. */
function contractsFor(stage: Stage, tags: readonly string[]): string[] {
  switch (stage) {
    case "inform":
      return [planContract()];
    case "plan-review":
      return [planContract(), questionsContract()];
    case "code-review":
      return [findingsContract(tags)];
    default:
      return [];
  }
}

const SUBAGENT_GUIDES: Record<PermissionProfile, readonly string[]> = {
  "read-only": [
    "- Delegate fact-finding only: searching the code, reading and summarising files or a reference repo, checking git history.",
    "- When the task spans distinct repos or features, send one worker per area, in parallel.",
    "- Keep every judgement for yourself: the plan, the questions and the findings. Check the evidence behind a finding yourself before you report it.",
    "- Brief it with only the exact paths (absolute paths for reference repos), the question and what to report back. Never paste the plan, the task context or the conversation: it sees only the brief.",
    "- Run independent jobs in parallel, never in the background. Skip delegation when doing the job yourself is quicker.",
  ],
  implement: [
    "- Delegate mechanical, self-contained jobs to it: an edit across named files, a search, running a build or test and reporting the result.",
    "- Keep design decisions, tricky logic and the final check of the worker's changes for yourself.",
    "- Brief it with only the exact files, the change or command, and what to report back. Never paste the plan, the task context or the conversation: it sees only the brief.",
    "- Run independent jobs in parallel, never in the background. Skip delegation when doing the job yourself is quicker.",
  ],
};

/**
 * How an agent step hands narrow jobs to the harness-defined sub-agent, and
 * how lean its briefs must be: the worker sees only the brief. Read-only
 * stages delegate fact-finding only and keep every judgement.
 */
export function subagentGuide(cli: AgentCli, profile: PermissionProfile): string {
  return [
    "## Sub-agents",
    "",
    `A cheaper, faster sub-agent, \`${SUBAGENT_NAME}\`, is available through the ${subagentTool(cli)} tool. It follows the same workspace rules.`,
    "",
    ...SUBAGENT_GUIDES[profile],
  ].join("\n");
}

/** The chat's and Discover's rules for drawn sketches and diagrams. */
const ILLUSTRATIONS = [
  "## Illustrations",
  "",
  "When the user asks for a diagram, sketch, mockup or illustration (or, in Discover, when the structure is easier to see than to read), you may include one fenced diagram block in `reply`.",
  "Prefer a ```mermaid fenced block for flowcharts, sequence diagrams and component or architecture diagrams. Use plain Mermaid syntax with an `accTitle:` line naming the diagram. Don't use `%%{init}%%` directives, `click` callbacks or styling (the app sets the colours), and keep it under 50 KB.",
  "Use a self-contained ```svg fenced block only for free-form sketches and mockups that Mermaid can't express: set `viewBox`, keep it under 100 KB, and use no scripts, event handlers, `<foreignObject>` or external references (links, images, fonts).",
  "In SVG, prefer the app's palette: cyan, magenta and green strokes and text on a dark background (draw a dark background rect).",
  "Outside the chat both show as code, so never put Mermaid or SVG in task descriptions or messages to tasks.",
] as const;

/**
 * The system prompt of the repo chat: the role, the read-only workspace rules
 * and the actions contract. The agent proposes actions; the user applies them.
 * `repoActions` (the repo chat only, never a task's chat) adds the actions on
 * registered repos and the rule that repo ids come from the state block.
 */
export function chatSystemPrompt(
  referenceRepos: readonly ReferenceRepoPrompt[] = [],
  { repoActions = false }: { repoActions?: boolean } = {},
): string {
  const refs = referenceReposSection(referenceRepos);
  return [
    "You are Blackwall's chat assistant for one repository. Answer questions about its code, its backlog and its tasks.",
    "Keep replies short and concrete; use markdown, and cite files as repo-relative paths.",
    "",
    ...ILLUSTRATIONS,
    "",
    "## Workspace rules",
    "",
    workspaceRules("read-only"),
    ...(refs === "" ? [] : ["", refs]),
    "",
    "## Actions contract",
    "",
    repoActions
      ? "Each message starts with a fresh `Blackwall state` block listing the repo's tasks, their open questions, the backlog items and every registered repository. It is the only source of task and question ids, and its `Repositories` section is the only source of repo ids."
      : "Each message starts with a fresh `Blackwall state` block listing the repo's tasks, their open questions and the backlog items. It is the only source of task and question ids.",
    "Reply with one JSON object: `reply` is your markdown answer, `actions` lists actions you propose. Nothing happens until the user applies one.",
    "",
    `- \`create-task\` \`{ title, description }\`: add a task to the repo's backlog. A title of at most ${MAX_TITLE_CHARS} characters; a description an engineer could plan from.`,
    "- `message-task` `{ taskId, message }`: instructions for a task waiting at a gate (status `needs-you`). Running tasks only read messages at a gate, so never propose it for a task that is not at one.",
    "- `answer-question` `{ taskId, questionId, answer }`: answer one open question of a task at the `questions` gate. Answering the last one continues the task.",
    "- `stop-task` `{ taskId }`: stop a `queued`, `running` or `needs-you` task.",
    "- `resume-task` `{ taskId, message? }`: resume an `interrupted` or `failed` task. `message` is guidance for the agent steps that failed or stopped. Leave it out for a task stopped at a gate (interrupted with a gate): resume puts it back at its gate, so message it there instead.",
    ...(repoActions
      ? [
          "- `update-repo-env` `{ repoId, cli, set?: [{ name, value }], unset?: [name] }`: change the environment variables one agent CLI runs with in any registered repo. `set` adds or overwrites a variable, `unset` removes one; other variables stay as they are. Propose one action per repo and CLI, with all of that repo's changes for the CLI in it, and never list a name twice. Names must match `[A-Za-z_][A-Za-z0-9_]*` and are case-sensitive. The state block lists only variable names, never values, so use only values the user gave you. Pick repos by the host or name the `Repositories` section lists.",
        ]
      : []),
    "",
    `Use only ${repoActions ? "task, question and repo" : "task and question"} ids from the state block and never invent tasks. Propose actions only when the user asks for them or they clearly help;`,
    "otherwise reply with an empty `actions` list.",
    "",
    "## Focused task",
    "",
    'When the message comes with a `Focused task` section, this conversation is about that task: "this task" means it.',
    "When a task failed or was interrupted, explain its error first, then propose `resume-task` with guidance that addresses it, or `message-task` when it waits at a gate.",
    "When the focused task lists a worktree, the current directory is that worktree: read its files and use `git status`, `git diff <base>...HEAD` and `git log` there to diagnose failed checks, errors and conflicts.",
    "Otherwise the current directory is the repo's checkout.",
  ].join("\n");
}

/** A task as the chat's state block lists it. */
export type ChatStateTask = Pick<
  Task,
  "id" | "title" | "origin" | "mode" | "status" | "stage" | "gate" | "error" | "shortSummary"
>;

/** An open question waiting on the user, as the chat's prompt lists it. */
export type ChatStateQuestion = Pick<GrillQuestion, "id" | "question">;

/** The task a task chat is about, given in full in the chat's prompt. */
export interface ChatFocus {
  task: ChatStateTask & Pick<Task, "plan">;
  questions: readonly ChatStateQuestion[];
  /** The task's worktree, set when the chat turn runs in it. */
  worktree?: { path: string; branch: string | null; base: string };
}

/** A backlog item as the chat's state block lists it. */
export type ChatStateBacklogItem = Pick<BacklogItem, "id" | "title" | "status" | "freeText">;

/**
 * A registered repo as the repo chat's state block lists it: the names of its
 * CLI environment variables, never their values, which may be secrets.
 */
export interface ChatStateRepo {
  id: string;
  name: string;
  /** The origin's host, lower-cased; null without a remote. */
  host: string | null;
  defaultCli: AgentCli;
  /** Variable names per CLI, sorted; a missing CLI sets none. */
  envNames: Partial<Record<AgentCli, readonly string[]>>;
}

function repoLine(repo: ChatStateRepo, currentRepoId: string | undefined): string {
  const env = AGENT_CLIS.map((cli) => {
    const names = repo.envNames[cli] ?? [];
    return `${cli}: ${names.length > 0 ? names.join(", ") : "(none)"}`;
  }).join("; ");
  return [
    `- \`${repo.id}\` ${repo.name}${repo.id === currentRepoId ? " (this repo)" : ""}`,
    `host ${repo.host ?? "none"}`,
    `default cli ${repo.defaultCli}`,
    `env ${env}`,
  ].join(" · ");
}

/** Longest backlog description excerpt in the chat's state block. */
const STATE_EXCERPT_CHARS = 200;

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > STATE_EXCERPT_CHARS ? `${flat.slice(0, STATE_EXCERPT_CHARS - 1)}…` : flat;
}

/** Longest error or plan the focused task section carries. */
export const CHAT_FOCUS_CHARS = 4000;

function capped(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > CHAT_FOCUS_CHARS ? `${trimmed.slice(0, CHAT_FOCUS_CHARS - 1)}…` : trimmed;
}

function focusSection({ task, questions, worktree }: ChatFocus): string[] {
  return [
    "## Focused task",
    "",
    'This conversation is about this task; "this task" means it.',
    "",
    `- id \`${task.id}\``,
    `- title ${task.title}`,
    `- status ${task.status} · stage ${task.stage ?? "none"} · gate ${task.gate ?? "none"}`,
    ...(worktree
      ? [
          `- worktree \`${worktree.path}\` (the current directory) · branch \`${worktree.branch ?? "none"}\` · forked from \`${worktree.base}\``,
        ]
      : []),
    "",
    ...(task.error ? ["### Error", "", capped(task.error), ""] : []),
    ...(task.plan ? ["### Plan", "", capped(task.plan), ""] : []),
    ...(questions.length > 0
      ? [
          "### Open questions for the user",
          "",
          ...questions.map((q) => `- \`${q.id}\` ${q.question.trim()}`),
          "",
        ]
      : []),
  ];
}

/** Longest the memories section gets; whole notes are added until the next would pass it. */
export const MEMORIES_PROMPT_CHARS = 4000;

/** A saved memory as prompts show it. */
export type PromptMemory = Pick<Memory, "kind" | "text" | "files" | "pinned">;

/**
 * What blackwall remembers about the repo, as a prompt section: one bullet per
 * note, most relevant first, up to {@link MEMORIES_PROMPT_CHARS}. Empty when
 * there are no notes.
 */
export function memoriesPromptSection(memories: readonly PromptMemory[]): string {
  if (memories.length === 0) return "";
  const head = [
    "## What blackwall remembers about this repo",
    "",
    "Notes saved by earlier tasks in this repo. They may be stale: when a note disagrees with the code, the code wins.",
    "",
  ].join("\n");
  let out = head;
  for (const m of memories) {
    const files = m.files?.length ? ` (files: ${m.files.join(", ")})` : "";
    const line = `- [${m.kind}] ${m.text.replace(/\s+/g, " ").trim()}${files}${m.pinned ? " (pinned)" : ""}\n`;
    if (out.length + line.length > MEMORIES_PROMPT_CHARS) break;
    out += line;
  }
  return out === head ? "" : out.trimEnd();
}

/** Longest earlier chat message carried into a fresh session's prompt. */
export const CHAT_HISTORY_ENTRY_CHARS = 2000;

/** An earlier chat message, replayed when the CLI session cannot be resumed. */
export interface ChatHistoryEntry {
  role: "user" | "assistant";
  text: string;
}

function historyEntry({ role, text }: ChatHistoryEntry): string {
  const trimmed = text.trim();
  const short =
    trimmed.length > CHAT_HISTORY_ENTRY_CHARS
      ? `${trimmed.slice(0, CHAT_HISTORY_ENTRY_CHARS - 1)}…`
      : trimmed;
  return `**${role === "user" ? "User" : "Assistant"}:** ${short}`;
}

/** A task in a state block, with its open questions on the lines below. */
function stateTaskLines(t: ChatStateTask, questions: readonly ChatStateQuestion[]): string[] {
  return [
    [
      `- \`${t.id}\` ${t.title}`,
      `origin ${t.origin.kind}${t.mode ? ` (${t.mode})` : ""}`,
      `status ${t.status}`,
      `stage ${t.stage ?? "none"}`,
      `gate ${t.gate ?? "none"}`,
      ...((t.status === "failed" || t.status === "interrupted") && t.error
        ? [`error: ${excerpt(t.error)}`]
        : []),
      ...(t.shortSummary ? [`summary: ${excerpt(t.shortSummary)}`] : []),
    ].join(" · "),
    ...questions.map((q) => `  - question \`${q.id}\`: ${excerpt(q.question)}`),
  ];
}

/** A backlog item in a state block. */
function backlogLine(i: ChatStateBacklogItem): string {
  return [
    `- \`${i.id}\` ${i.title}`,
    `status ${i.status}`,
    ...(i.freeText.trim() ? [excerpt(i.freeText)] : []),
  ].join(" · ");
}

/** The earlier conversation a fresh CLI session gets; nothing without history. */
function historySection(history: readonly ChatHistoryEntry[]): string[] {
  return history.length > 0
    ? ["## Earlier conversation", "", ...history.flatMap((h) => [historyEntry(h), ""])]
    : [];
}

/**
 * One chat message's prompt: a fresh `Blackwall state` block with the repo's
 * unarchived tasks (with the error of failed and interrupted ones, and the
 * open questions per task in `questions`) and backlog items, then the user's
 * text. A `focus` task adds a `Focused task` section with its error, plan and
 * open questions in full. `repos` (the repo chat only) adds a `Repositories`
 * section after the backlog, marking `currentRepoId` as this repo and listing
 * env variable names only. Relevant `memories` about the repo follow. A turn that starts a new CLI session also gets the
 * earlier conversation, each message truncated to
 * {@link CHAT_HISTORY_ENTRY_CHARS}.
 */
export function chatStatePrompt({
  tasks,
  backlog,
  text,
  questions = {},
  focus,
  history = [],
  memories = [],
  repos,
  currentRepoId,
}: {
  tasks: readonly ChatStateTask[];
  backlog: readonly ChatStateBacklogItem[];
  text: string;
  /** Open questions waiting on the user, by task id. */
  questions?: Readonly<Record<string, readonly ChatStateQuestion[]>>;
  focus?: ChatFocus;
  history?: readonly ChatHistoryEntry[];
  /** What blackwall remembers about the repo that bears on this message. */
  memories?: readonly PromptMemory[];
  /** Every registered repo, for the repo chat's actions on repos. */
  repos?: readonly ChatStateRepo[];
  /** The repo this chat belongs to, marked in `repos`. */
  currentRepoId?: string;
}): string {
  const remembered = memoriesPromptSection(memories);
  const taskLines = tasks.flatMap((t) => stateTaskLines(t, questions[t.id] ?? []));
  const backlogLines = backlog.map(backlogLine);
  return [
    "## Blackwall state",
    "",
    "### Tasks",
    "",
    ...(taskLines.length > 0 ? taskLines : ["(none)"]),
    "",
    "### Backlog",
    "",
    ...(backlogLines.length > 0 ? backlogLines : ["(none)"]),
    "",
    ...(repos
      ? [
          "### Repositories",
          "",
          ...(repos.length > 0 ? repos.map((r) => repoLine(r, currentRepoId)) : ["(none)"]),
          "",
        ]
      : []),
    ...(remembered ? [remembered, ""] : []),
    ...historySection(history),
    ...(focus ? focusSection(focus) : []),
    "## Message",
    "",
    text,
  ].join("\n");
}

/**
 * The system prompt of a Discover exploration: explore code, architecture and
 * issues across the repos in scope, read-only, drawing diagrams on request,
 * and propose only `create-task` (in a scope repo, optionally reading others).
 */
export function exploreSystemPrompt(referenceRepos: readonly ReferenceRepoPrompt[] = []): string {
  const refs = referenceReposSection(referenceRepos);
  return [
    "You are Blackwall's exploration assistant. The user explores code, architecture and issues across the repositories in scope, conversationally.",
    "Explain how things fit together across the repos. Keep replies concrete; use markdown, and cite files as repo-relative paths with the repo name.",
    "Draw a diagram when the user asks for one or when the structure is easier to see than to read.",
    "",
    ...ILLUSTRATIONS,
    "",
    "## Workspace rules",
    "",
    workspaceRules("read-only"),
    "The current directory is the home repo's checkout; the other repos in scope are listed below.",
    ...(refs === "" ? [] : ["", refs]),
    "",
    "## Actions contract",
    "",
    "Each message starts with a fresh `Blackwall state` block listing the repos in scope (the first is home) and, per repo, its tasks and backlog items. Its `Scope` section is the only source of repo ids.",
    "The block may also hold an `Issues` section with open GitHub and Jira issues per repo (possibly not all of them), and an `Attached issue` with one issue's full details: the attached issue is what the user wants to focus on.",
    "Reply with one JSON object: `reply` is your markdown answer, `actions` lists actions you propose. Nothing happens until the user applies one.",
    "",
    `- \`create-task\` \`{ title, description, repoId?, referenceRepoIds?, fromAttachedIssue? }\`: when the exploration turns into work, add a task to the backlog of \`repoId\`, a repo from \`Scope\` (home when left out). \`referenceRepoIds\` lists other scope repos the task needs to read. Set \`fromAttachedIssue\` to true only when the task is the attached issue's own work, with \`repoId\` set to the scope repo the attached issue belongs to; the task is then linked to that issue. Leave it out for anything else. A title of at most ${MAX_TITLE_CHARS} characters; a description an engineer could plan from.`,
    "",
    "Propose no other action kind. Use only repo ids from the `Scope` section. Propose a task only when the user asks for one or the conversation clearly arrived at work to do;",
    "otherwise reply with an empty `actions` list.",
  ].join("\n");
}

/** An open issue of a repo in an exploration's scope. */
export interface ExploreStateIssue {
  /** `#123` for GitHub, `ABC-12` for Jira. */
  key: string;
  title: string;
  labels: readonly string[];
  /** The description's opening as plain text. */
  excerpt: string;
}

/** A repo in scope of an exploration, with its tasks, backlog and open issues. */
export interface ExploreStateRepo {
  id: string;
  name: string;
  /** The origin's host, lower-cased; null without a remote. */
  host: string | null;
  tasks: readonly ChatStateTask[];
  backlog: readonly ChatStateBacklogItem[];
  /** Open issues, newest first; none when unknown. */
  issues?: readonly ExploreStateIssue[];
}

/**
 * The issue pinned to an exploration; `context` is its Inform markdown, null
 * when unreadable; `repo` is the scope repo it belongs to, absent when none.
 */
export interface ExploreAttachedIssue {
  key: string;
  title: string;
  context: string | null;
  repo?: { id: string; name: string };
}

/** Most issues listed per repo in an exploration's state block. */
export const EXPLORE_ISSUES_PER_REPO = 25;
/** Character budget of the `Issues` section, split evenly across repos with issues. */
export const EXPLORE_ISSUES_MAX_CHARS = 6000;
/** Longest attached issue context an exploration's state block carries. */
export const EXPLORE_ATTACHED_ISSUE_CHARS = 8000;

function issueLine(i: ExploreStateIssue): string {
  return [
    `- \`${i.key}\` ${i.title}`,
    ...(i.labels.length > 0 ? [`labels ${i.labels.join(", ")}`] : []),
    ...(i.excerpt.trim() ? [excerpt(i.excerpt)] : []),
  ].join(" · ");
}

/**
 * The `Issues` section: per repo with issues, its newest issues that fit
 * {@link EXPLORE_ISSUES_PER_REPO} and an even share of
 * {@link EXPLORE_ISSUES_MAX_CHARS}; nothing when no repo has issues.
 */
function issuesSection(repos: readonly ExploreStateRepo[]): string[] {
  const listed = repos.filter((r) => (r.issues?.length ?? 0) > 0);
  if (listed.length === 0) return [];
  const budget = Math.floor(EXPLORE_ISSUES_MAX_CHARS / listed.length);
  return [
    "### Issues",
    "",
    ...listed.flatMap((r) => {
      const issues = r.issues ?? [];
      const lines: string[] = [];
      let used = 0;
      for (const issue of issues.slice(0, EXPLORE_ISSUES_PER_REPO)) {
        const line = issueLine(issue);
        if (used + line.length + 1 > budget) break;
        lines.push(line);
        used += line.length + 1;
      }
      const dropped = issues.length - lines.length;
      return [
        `${r.name}:`,
        "",
        ...lines,
        ...(dropped > 0 ? [`(${dropped} more not listed)`] : []),
        "",
      ];
    }),
  ];
}

function attachedIssueSection(issue: ExploreAttachedIssue): string[] {
  const belongs = issue.repo
    ? `Belongs to \`${issue.repo.name}\` (\`${issue.repo.id}\`)`
    : "Belongs to no repo in scope";
  const context = issue.context?.trim();
  if (!context) {
    return [
      "### Attached issue",
      "",
      belongs,
      "",
      `${issue.key} · ${issue.title} (details could not be read)`,
      "",
    ];
  }
  const body =
    context.length > EXPLORE_ATTACHED_ISSUE_CHARS
      ? `${context.slice(0, EXPLORE_ATTACHED_ISSUE_CHARS - 1)}…`
      : context;
  return ["### Attached issue", "", belongs, "", body, ""];
}

/**
 * One exploration message's prompt: a `Blackwall state` block with a `Scope`
 * section (the first repo is home), each repo's unarchived tasks and backlog
 * under its name, an `Issues` section with each repo's open issues (see
 * {@link EXPLORE_ISSUES_MAX_CHARS}), the `attachedIssue` in full, the home
 * repo's relevant memories, the earlier conversation on a fresh CLI session,
 * then the user's text.
 */
export function exploreStatePrompt({
  repos,
  text,
  attachedIssue,
  history = [],
  memories = [],
}: {
  /** The live repos in scope, home first. */
  repos: readonly ExploreStateRepo[];
  text: string;
  /** The issue pinned to the exploration. */
  attachedIssue?: ExploreAttachedIssue;
  history?: readonly ChatHistoryEntry[];
  /** What blackwall remembers about the home repo that bears on this message. */
  memories?: readonly PromptMemory[];
}): string {
  const remembered = memoriesPromptSection(memories);
  return [
    "## Blackwall state",
    "",
    "### Scope",
    "",
    ...repos.map(
      (r, i) => `- \`${r.id}\` ${r.name} · host ${r.host ?? "none"}${i === 0 ? " (home)" : ""}`,
    ),
    "",
    ...repos.flatMap((r) => {
      const taskLines = r.tasks.flatMap((t) => stateTaskLines(t, []));
      const backlogLines = r.backlog.map(backlogLine);
      return [
        `#### ${r.name}`,
        "",
        "Tasks:",
        "",
        ...(taskLines.length > 0 ? taskLines : ["(none)"]),
        "",
        "Backlog:",
        "",
        ...(backlogLines.length > 0 ? backlogLines : ["(none)"]),
        "",
      ];
    }),
    ...issuesSection(repos),
    ...(attachedIssue ? attachedIssueSection(attachedIssue) : []),
    ...(remembered ? [remembered, ""] : []),
    ...historySection(history),
    "## Message",
    "",
    text,
  ].join("\n");
}

/**
 * The system prompt of a voice command: act on a speech transcript through
 * the blackwall MCP tools only, which act at once, and ask when unsure.
 */
export function voiceSystemPrompt(): string {
  return [
    "You are Blackwall's voice control. The user spoke a command; carry it out with the `blackwall` MCP tools.",
    "Act only through the blackwall tools. Do not read, search or change files and do not run commands.",
    "Every tool acts at once: there is no confirmation step after it.",
    "",
    "## The transcript",
    "",
    "The message is a speech transcript and may contain recognition errors: read it for what the user most likely said.",
    "Match backlog item, repository and task names loosely, but use only ids from the `Voice state` block; never invent one.",
    'Read spoken numbers loosely too: "question to" or "question two" is question 2.',
    "",
    "## Commands",
    "",
    `- "Create a task", "new task …": \`create_task\` with a title of at most ${MAX_TITLE_CHARS} characters and, when the user gave one, a description. It opens the New task form with them and replaces any open draft.`,
    '- "Add a description …", "change the title to …", "also …": `update_task_draft` on the open draft; `append_description` adds to the description instead of replacing it.',
    '- "Confirm", "yes", "go ahead", "create it": `submit_task_draft` when the state block shows a draft. It creates the task once; if it asks for a description, ask the user for one.',
    '- "Start …", "run …" a backlog item: `run_backlog_item` with the id of the waiting item it names.',
    '- "Turn run backlog on" or "off": `set_backlog_runner`.',
    '- "Show the grid wall", "background grid", "show the grid", "go home": `show_grid_wall`.',
    '- "Switch repo to …", "select …": `select_repo` with the id of the repository it names.',
    `- "Write to chat …", "tell the chat …", "ask the chat …": \`send_chat_message\` with the message. It opens the chat panel. On a task page, chat always goes to the focused task's conversation; otherwise to the selected repo's chat.`,
    '- "Answer question 2: …", "respond to grill question 2 …": `answer_grill_question` on the focused task, with the `Q` number from the state block and the answer. Pass a plain "yes" or "no" on as the answer text.',
    '- "Open the task that needs me", "open …": `open_task` with an id from `Tasks waiting on you`. Without a name, open the first one listed and say how many others are waiting.',
    '- "Approve the plan": `approve_plan` on the focused task.',
    "",
    "Grill answers and plan approval act only on the focused task; when none is focused, tell the user to open the task first.",
    "When one command both switches repo and writes to chat, only switch the repo and tell the user to say the chat message again as a separate command.",
    "",
    "If the request is ambiguous or matches none of these, or more than one backlog item, repository or task fits, call no tool and ask a short question instead.",
    "",
    "## Reply",
    "",
    "End with one short plain sentence on what was done. When a tool returns an error, relay it as it is.",
  ].join("\n");
}

/** A waiting backlog item as a voice command's state block lists it. */
export type VoiceStateBacklogItem = Pick<BacklogItem, "id" | "title">;

/** The task open in the tab that sent a voice command, as its state block shows it. */
export interface VoiceStateFocus {
  id: string;
  title: string;
  repoName: string;
  status: TaskStatus;
  gate: Gate | null;
  stage: Stage | null;
  /** The grill questions open for the user, numbered as the task view numbers them. */
  questions: readonly { number: number; question: string }[];
}

/** A task waiting on the user, as a voice command's state block lists it. */
export interface VoiceStateWaitingTask {
  id: string;
  title: string;
  repoName: string;
  gate: Gate | null;
}

/**
 * One voice command's prompt: a `Voice state` block with the repo's waiting
 * backlog items, its backlog runner switch (and whether Settings turned the
 * runner off for every repo), the open draft, the repositories, the focused
 * task and the tasks waiting on the user, the selected repo's memories
 * relevant to the transcript, then the transcript.
 */
export function voiceCommandPrompt({
  text,
  backlog,
  runner,
  draft,
  repos,
  selectedRepoId,
  focus,
  waiting,
  memories = [],
  discover = false,
  exploration = null,
}: {
  text: string;
  backlog: readonly VoiceStateBacklogItem[];
  /** `enabled`: the repo's switch; `global`: the runner setting for every repo. */
  runner: { enabled: boolean; global: boolean };
  draft: { title: string; description: string } | null;
  repos: readonly Pick<Repo, "id" | "name">[];
  selectedRepoId: string;
  focus: VoiceStateFocus | null;
  waiting: readonly VoiceStateWaitingTask[];
  /** What blackwall remembers about the selected repo that bears on the transcript. */
  memories?: readonly PromptMemory[];
  /** The sending tab is in Discover. */
  discover?: boolean;
  /** The exploration open in Discover; null on the start state or outside Discover. */
  exploration?: { title: string } | null;
}): string {
  const remembered = memoriesPromptSection(memories);
  const backlogLines = backlog.map((i) => `- \`${i.id}\` ${i.title}`);
  const repoLines = repos.map(
    (r) => `- \`${r.id}\` ${r.name}${r.id === selectedRepoId ? " (selected)" : ""}`,
  );
  const waitingLines = waiting.map(
    (t) => `- \`${t.id}\` ${t.title} (${t.repoName}, ${t.gate ?? "no gate"})`,
  );
  return [
    "## Voice state",
    "",
    "### Waiting backlog items",
    "",
    ...(backlogLines.length > 0 ? backlogLines : ["(none)"]),
    "",
    `Backlog runner: ${runner.enabled ? "on" : "off"}${runner.global ? "" : " (off for every repo in Settings)"}`,
    "",
    "### Task draft",
    "",
    ...(draft
      ? [`- title: ${draft.title}`, `- description: ${draft.description.trim() || "(empty)"}`]
      : ["(none)"]),
    "",
    "### Repositories",
    "",
    ...(repoLines.length > 0 ? repoLines : ["(none)"]),
    "",
    "### Focused task",
    "",
    ...(focus
      ? [
          `- id: \`${focus.id}\``,
          `- title: ${focus.title}`,
          `- repo: ${focus.repoName}`,
          `- status: ${focus.status}`,
          `- gate: ${focus.gate ?? "(none)"}`,
          `- stage: ${focus.stage ?? "(none)"}`,
          ...(focus.gate === "questions"
            ? [
                "",
                "Questions open for you:",
                ...(focus.questions.length > 0
                  ? focus.questions.map((q) => `- Q${q.number}: ${q.question}`)
                  : ["(none)"]),
              ]
            : []),
        ]
      : ["(none)"]),
    "",
    "### Tasks waiting on you",
    "",
    ...(waitingLines.length > 0 ? waitingLines : ["(none)"]),
    "",
    ...(discover
      ? [
          "### Discover",
          "",
          "The user is in Discover. Chat messages go to the open exploration, not the repo's or a task's chat.",
          `- open exploration: ${exploration ? exploration.title : "(none: the user is starting a new one)"}`,
          "",
        ]
      : []),
    ...(remembered ? [remembered, ""] : []),
    "## Transcript",
    "",
    text,
  ].join("\n");
}

/**
 * The system prompt for one step: the agent's persona, the workspace rules for
 * its permission profile and the output contracts of the stage: the plan
 * contract for Inform, plan and questions for Plan review, and the tag list and
 * findings contract for Code review. Read-only agents also get their reference
 * repos ({@link referenceReposSection}). Agents on a CLI with the worker
 * ({@link SUBAGENT_CLIS}) also get the sub-agent guide for their profile.
 */
export function buildSystemPrompt({
  agent,
  stage,
  profile,
  cli,
  tags,
  referenceRepos = [],
}: SystemPromptContext): string {
  const parts = [
    agent.prompt.trim(),
    `## Workspace rules\n\n${WORKSPACE_RULES[profile]}`,
    profile === "read-only" ? referenceReposSection(referenceRepos) : "",
    ...contractsFor(stage, tags),
    ...(SUBAGENT_CLIS.includes(cli) ? [subagentGuide(cli, profile)] : []),
  ];
  return parts.filter((part) => part !== "").join("\n\n");
}
