import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  CHAT_CLEAR_COMMAND,
  DEFAULT_EXPLORATION_TITLE,
  MAX_TITLE_CHARS,
  chatReplyJsonSchema,
  chatReplySchema,
  cliEnvFor,
  explorationIssueInRepo,
  originRef,
  remoteHost,
  type AgentCli,
  type ChatAction,
  type ChatActionProposal,
  type ChatMessage,
  type ChatState,
  type ExplorationIssue,
  type Repo,
  type ServerEvent,
  type Task,
} from "@blackwall/shared";
import { AgentRunError, type AgentAdapter, type AgentResult } from "../agents/adapters/types.js";
import { permissionsFor } from "../agents/permissions.js";
import {
  chatStatePrompt,
  chatSystemPrompt,
  exploreStatePrompt,
  exploreSystemPrompt,
  type ChatFocus,
  type ChatStateQuestion,
  type ChatStateRepo,
  type ExploreStateIssue,
} from "../agents/prompts.js";
import type { ExplorationRow, Repositories } from "../db/repositories.js";
import { ExplorationNotFoundError } from "../explorations/errors.js";
import { localBranchOf } from "../git/branches.js";
import { TaskNotFoundError, TaskStateError } from "../pipeline/engine.js";
import { referenceReposFrom, referenceReposOf, RepoNotFoundError } from "../repos/service.js";
import { draftReply } from "./draft.js";

/** A message sent while the chat still answers the previous one. Maps to 409 like a task state conflict. */
export class ChatBusyError extends TaskStateError {
  constructor() {
    super("The chat is still answering");
    this.name = "ChatBusyError";
  }
}

export class ChatActionNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`Chat action ${id} not found`);
    this.name = "ChatActionNotFoundError";
  }
}

export class ChatMessageNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`Chat message ${id} not found`);
    this.name = "ChatMessageNotFoundError";
  }
}

/**
 * Which conversation: a repo's own chat, a task's, or a Discover exploration's.
 * Repo vs task is decided by the scope, never by whether the task still exists.
 */
export type ChatScope =
  | { kind: "repo"; repoId: string }
  | { kind: "task"; repoId: string; taskId: string }
  | { kind: "exploration"; explorationId: string };

/** The repo's chat scope, or that task's when `taskId` is given. */
export function repoChatScope(repoId: string, taskId?: string): ChatScope {
  return taskId === undefined ? { kind: "repo", repoId } : { kind: "task", repoId, taskId };
}

function keyOf(scope: ChatScope): string {
  switch (scope.kind) {
    case "repo":
      return `${scope.repoId}:`;
    case "task":
      return `${scope.repoId}:${scope.taskId}`;
    case "exploration":
      return `exploration:${scope.explorationId}`;
  }
}

/** An exploration's title from its first message: the first line, capped at {@link MAX_TITLE_CHARS}. */
export function explorationTitleFrom(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > MAX_TITLE_CHARS ? `${line.slice(0, MAX_TITLE_CHARS - 1)}…` : line;
}

export interface ChatServiceOptions {
  adapters: Partial<Record<AgentCli, AgentAdapter>>;
  /** Registered repos; the repo chat lists them all, with env variable names but no values. */
  repos: Pick<Repositories["repos"], "get" | "list">;
  tasks: Pick<Repositories["tasks"], "list" | "get">;
  /** Grill questions; the open ones of tasks at the `questions` gate reach the prompt. */
  questions: Pick<Repositories["grillQuestions"], "listByTask">;
  backlogItems: Pick<Repositories["backlogItems"], "list">;
  /** The repo's memories; those relevant to the message (and the focused task) reach the prompt. */
  memories: Pick<Repositories["memories"], "relevant">;
  messages: Pick<
    Repositories["chatMessages"],
    "list" | "latestSession" | "insert" | "setActions" | "deleteConversation"
  >;
  /** Discover explorations; without them every exploration scope is not found. */
  explorations?: Pick<Repositories["explorations"], "get" | "update" | "touch" | "setUnread">;
  explorationMessages?: Pick<
    Repositories["explorationMessages"],
    "list" | "latestSession" | "insert" | "setActions" | "deleteConversation"
  >;
  /** Earlier messages a turn on a fresh CLI session carries; defaults to {@link CHAT_HISTORY_LIMIT}. */
  historyLimit?: number;
  /**
   * A scope repo's open issues (GitHub and Jira), newest first, for an
   * exploration turn's state block; never asks for a token. Failures, slow
   * answers and aborts leave the repo without issues.
   */
  scopeIssues?: (repo: Repo, signal: AbortSignal) => Promise<ExploreStateIssue[]>;
  /** An exploration's attached issue as Inform markdown; undefined when it cannot be read. */
  attachedIssueContext?: (
    issue: ExplorationIssue,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  /** The model chat turns run on for a CLI; undefined runs the CLI's default. */
  modelFor: (cli: AgentCli) => string | undefined;
  publish: (event: ServerEvent) => void;
}

export type ChatService = ReturnType<typeof createChatService>;

/** Earlier user and assistant messages replayed when the CLI session cannot be resumed. */
export const CHAT_HISTORY_LIMIT = 20;

/** At most one `chat.upserted` per this many ms while a reply streams in as the draft. */
export const CHAT_DRAFT_THROTTLE_MS = 100;

/** Longest an exploration turn waits for issues before it answers without them. */
export const ISSUE_FETCH_TIMEOUT_MS = 10_000;

/**
 * `promise`'s value, or `fallback` once it rejects, `ms` pass or `signal`
 * aborts (at once when it already has). Never rejects; cleans up after itself.
 */
function settle<T>(
  promise: Promise<T>,
  fallback: T,
  signal: AbortSignal,
  ms = ISSUE_FETCH_TIMEOUT_MS,
): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.resolve(fallback);
  }
  return new Promise<T>((resolve) => {
    const done = (value: T) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => done(fallback);
    const timer = setTimeout(onAbort, ms);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(done, () => done(fallback));
  });
}

/** One conversation (a repo's, a task's or an exploration's): the state clients see, plus the CLI session and the running turn. */
interface ChatEntry {
  scope: ChatScope;
  state: ChatState;
  sessionId: string | null;
  /** The CLI `sessionId` belongs to; a turn on another CLI starts a new session. */
  sessionCli: AgentCli | null;
  /**
   * The directory `sessionId` ran in; a turn elsewhere starts a new session.
   * Null when unknown (a session loaded from the database), which is tried.
   */
  sessionCwd: string | null;
  /** Bumped by `/clear` and shutdown, so a turn that started before drops its result. */
  generation: number;
  controller: AbortController | null;
  /** The running turn; settles once its CLI run has ended. */
  turn: Promise<void> | null;
  /** The throttled publish of the running turn's latest draft, when one is pending. */
  draftTimer: ReturnType<typeof setTimeout> | null;
}

const TARGET_KEYS = ["file_path", "path", "command", "pattern", "url", "query", "description"];
const ACTIVITY_TARGET_CHARS = 80;

/** What a tool call is doing, as the activity line shows it: `Grep · useTheme`. */
export function activityFor(name: string, input: unknown): string {
  const fields =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  for (const key of TARGET_KEYS) {
    const value = fields[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const target = value.trim().split("\n")[0]!;
    const short =
      target.length > ACTIVITY_TARGET_CHARS
        ? `${target.slice(0, ACTIVITY_TARGET_CHARS - 1)}…`
        : target;
    return `${name} · ${short}`;
  }
  return name;
}

/** A repo as the repo chat's state block lists it: env variable names only, never values. */
function stateRepo(repo: Repo): ChatStateRepo {
  const envNames: ChatStateRepo["envNames"] = {};
  for (const [cli, vars] of Object.entries(repo.cliEnv) as [AgentCli, Record<string, string>][]) {
    envNames[cli] = Object.keys(vars).sort();
  }
  return {
    id: repo.id,
    name: repo.name,
    host: remoteHost(repo.remoteUrl),
    defaultCli: repo.defaultCli,
    envNames,
  };
}

/** A repo or task chat's `create-task` without the fields only explorations fill in. */
function stripExplorationFields(action: ChatActionProposal): ChatActionProposal {
  if (action.kind !== "create-task") return action;
  return { kind: action.kind, title: action.title, description: action.description };
}

function message(role: ChatMessage["role"], text: string, actions: ChatAction[] = []): ChatMessage {
  return { id: randomUUID(), role, text, actions, createdAt: new Date().toISOString() };
}

/**
 * The chat: one conversation per repo, plus one per task and one per Discover
 * exploration, stored in SQLite
 * and loaded on first use. A task's conversation always focuses that task
 * (archived ones too); the repo's never has a focused task. Each message runs
 * the repo's default CLI once, headless and read-only in the repo's checkout,
 * or in the focused task's worktree when it has one on disk, and may read the
 * task's reference repos (the repo's in the repo's conversation), continuing
 * the conversation's CLI session; when that session cannot
 * be resumed or ran in another directory, the prompt carries the last
 * `historyLimit` messages instead. The agent answers with a markdown reply
 * and proposed actions; the user applies those through the existing endpoints
 * and marks them applied here. The user can also add an action to an
 * assistant message themselves (e.g. turning a reply into a task). Every
 * change is published as `chat.upserted`. While the CLI writes its answer
 * (Claude and Copilot stream it), the reply so far is the live `draft`,
 * published at most every {@link CHAT_DRAFT_THROTTLE_MS}; the final reply
 * replaces it.
 */
export function createChatService({
  adapters,
  repos,
  tasks,
  questions,
  backlogItems,
  memories,
  messages,
  explorations,
  explorationMessages,
  historyLimit = CHAT_HISTORY_LIMIT,
  scopeIssues,
  attachedIssueContext,
  modelFor,
  publish,
}: ChatServiceOptions) {
  /** Keyed by {@link keyOf}. */
  const chats = new Map<string, ChatEntry>();
  /** Tasks being or already deleted: their chat takes no new turn. */
  const forgotten = new Set<string>();
  /** Explorations being or already deleted. */
  const forgottenExplorations = new Set<string>();

  function repoOf(repoId: string): Repo {
    const repo = repos.get(repoId);
    if (!repo) throw new RepoNotFoundError(repoId);
    return repo;
  }

  /** The repo's task, archived or not; {@link TaskNotFoundError} for another repo's or a forgotten one. */
  function taskOf(repo: Repo, taskId: string): Task {
    const task = forgotten.has(taskId) ? undefined : tasks.get(taskId);
    if (!task || task.repoId !== repo.id) throw new TaskNotFoundError(taskId);
    return task;
  }

  /** The exploration; {@link ExplorationNotFoundError} for an unknown or forgotten one. */
  function explorationOf(id: string): ExplorationRow {
    const row = forgottenExplorations.has(id) ? undefined : explorations?.get(id);
    if (!row || !explorationMessages) throw new ExplorationNotFoundError(id);
    return row;
  }

  /** The exploration's scope repos that are still registered, in order: the first is home. */
  function liveScope(row: ExplorationRow): Repo[] {
    return row.repoIds.flatMap((id) => {
      const repo = repos.get(id);
      return repo ? [repo] : [];
    });
  }

  function entryFor(scope: ChatScope, homeRepoId: string): ChatEntry {
    const key = keyOf(scope);
    let entry = chats.get(key);
    if (!entry) {
      const taskId = scope.kind === "task" ? scope.taskId : null;
      const explorationId = scope.kind === "exploration" ? scope.explorationId : null;
      const session =
        explorationId !== null
          ? explorationMessages!.latestSession(explorationId)
          : messages.latestSession(homeRepoId, taskId);
      entry = {
        scope,
        state: {
          repoId: homeRepoId,
          taskId,
          explorationId,
          busy: false,
          activity: null,
          draft: null,
          messages:
            explorationId !== null
              ? explorationMessages!.list(explorationId)
              : messages.list(homeRepoId, taskId),
        },
        sessionId: session?.sessionId ?? null,
        sessionCli: session?.cli ?? null,
        sessionCwd: null,
        generation: 0,
        controller: null,
        turn: null,
        draftTimer: null,
      };
      chats.set(key, entry);
    }
    return entry;
  }

  /**
   * The conversation of a scope. Throws {@link RepoNotFoundError},
   * {@link TaskNotFoundError} or {@link ExplorationNotFoundError} when what it
   * belongs to is gone.
   */
  function open(scope: ChatScope): ChatEntry {
    if (scope.kind === "exploration") {
      const row = explorationOf(scope.explorationId);
      return entryFor(scope, row.repoIds[0]!);
    }
    const repo = repoOf(scope.repoId);
    if (scope.kind === "task") taskOf(repo, scope.taskId);
    return entryFor(scope, repo.id);
  }

  /** Stores a conversation's message. */
  function insertMessage(
    entry: ChatEntry,
    msg: ChatMessage,
    session: { sessionId: string; cli: AgentCli } | undefined,
  ): void {
    const values = {
      id: msg.id,
      role: msg.role,
      text: msg.text,
      actions: msg.actions,
      createdAt: new Date(msg.createdAt),
      ...(session ? { sessionId: session.sessionId, cli: session.cli } : {}),
    };
    if (entry.scope.kind === "exploration") {
      explorationMessages!.insert({ ...values, explorationId: entry.scope.explorationId });
    } else {
      messages.insert({ ...values, repoId: entry.state.repoId, taskId: entry.state.taskId });
    }
  }

  function storeActions(entry: ChatEntry, messageId: string, actions: ChatAction[]): void {
    if (entry.scope.kind === "exploration") explorationMessages!.setActions(messageId, actions);
    else messages.setActions(messageId, actions);
  }

  function deleteConversation(entry: ChatEntry): void {
    if (entry.scope.kind === "exploration") {
      explorationMessages!.deleteConversation(entry.scope.explorationId);
    } else {
      messages.deleteConversation(entry.state.repoId, entry.state.taskId);
    }
  }

  /** Marks an exploration's conversation unread; a no-op for repo and task chats. */
  function markUnread(entry: ChatEntry): void {
    if (entry.scope.kind === "exploration")
      explorations?.setUnread(entry.scope.explorationId, true);
  }

  /** Replaces the entry's state and announces it. */
  function update(entry: ChatEntry, patch: Partial<ChatState>): ChatState {
    entry.state = { ...entry.state, ...patch };
    publish({ type: "chat.upserted", payload: { chat: entry.state } });
    return entry.state;
  }

  /**
   * Stores a message, with the CLI session an assistant turn ended on, and
   * appends it along with any other state change.
   */
  function append(
    entry: ChatEntry,
    msg: ChatMessage,
    {
      session,
      patch,
    }: { session?: { sessionId: string; cli: AgentCli }; patch?: Partial<ChatState> } = {},
  ): ChatState {
    insertMessage(entry, msg, session);
    return update(entry, { ...patch, messages: [...entry.state.messages, msg] });
  }

  /** Cancels a pending draft publish. */
  function cancelDraft(entry: ChatEntry): void {
    if (entry.draftTimer) clearTimeout(entry.draftTimer);
    entry.draftTimer = null;
  }

  /** Open questions waiting on the user, for a task at the `questions` gate. */
  function openQuestions(task: Task): ChatStateQuestion[] {
    if (task.status !== "needs-you" || task.gate !== "questions") return [];
    return questions
      .listByTask(task.id)
      .filter((q) => q.needsHuman && q.answer === null)
      .map(({ id, question }) => ({ id, question }));
  }

  /** Issues an exploration turn reads: each scope repo's, and the attached issue's context. */
  interface TurnIssues {
    /** By scope repo, in scope order. */
    issues: readonly (readonly ExploreStateIssue[])[];
    context: string | undefined;
  }

  /**
   * Reads each scope repo's open issues and the attached `issue`'s context in
   * parallel; anything that fails, is slow or is aborted is left out.
   */
  async function readIssues(
    scopeRepos: readonly Repo[],
    issue: ExplorationIssue | null,
    signal: AbortSignal,
  ): Promise<TurnIssues> {
    const [issues, context] = await Promise.all([
      Promise.all(
        scopeRepos.map((r) =>
          scopeIssues
            ? settle(
                Promise.resolve().then(() => scopeIssues(r, signal)),
                [] as ExploreStateIssue[],
                signal,
              )
            : Promise.resolve([] as ExploreStateIssue[]),
        ),
      ),
      issue && attachedIssueContext
        ? settle(
            Promise.resolve().then(() => attachedIssueContext(issue, signal)),
            undefined,
            signal,
          )
        : Promise.resolve(undefined),
    ]);
    return { issues, context };
  }

  /**
   * The prompt pieces of an exploration turn, over its live scope repos (home
   * first), with their `read` issues and the attached `issue`.
   */
  function explorationTurn(
    scopeRepos: readonly Repo[],
    text: string,
    issue: ExplorationIssue | null,
    { issues, context }: TurnIssues,
  ) {
    const home = scopeRepos[0]!;
    const unarchived = tasks.list().filter((t) => t.archivedAt === null);
    const issueRepo = issue ? scopeRepos.find((r) => explorationIssueInRepo(issue, r)) : undefined;
    const state = {
      repos: scopeRepos.map((r, i) => ({
        id: r.id,
        name: r.name,
        host: remoteHost(r.remoteUrl),
        tasks: unarchived.filter((t) => t.repoId === r.id),
        backlog: backlogItems.list(r.id),
        issues: issues[i] ?? [],
      })),
      ...(issue
        ? {
            attachedIssue: {
              key: originRef(issue),
              title: issue.title,
              context: context ?? null,
              ...(issueRepo ? { repo: { id: issueRepo.id, name: issueRepo.name } } : {}),
            },
          }
        : {}),
      memories: memories.relevant(home.id, text),
      text,
    };
    const refs = referenceReposFrom(
      repos,
      home.id,
      scopeRepos.slice(1).map((r) => r.id),
    );
    const scopeIds = new Set(scopeRepos.map((r) => r.id));
    /**
     * Only `create-task`, in a scope repo (home otherwise), reading only other
     * scope repos. One marked `fromAttachedIssue` in the issue's own repo
     * carries a frozen copy of the attached issue; the flag itself is dropped.
     */
    const actions = (
      proposed: readonly ChatActionProposal[],
    ): (ChatActionProposal & { issue?: ExplorationIssue })[] =>
      proposed.flatMap((a) => {
        if (a.kind !== "create-task") return [];
        const repoId = a.repoId !== undefined && scopeIds.has(a.repoId) ? a.repoId : home.id;
        const referenceRepoIds = [
          ...new Set((a.referenceRepoIds ?? []).filter((id) => scopeIds.has(id) && id !== repoId)),
        ];
        const target = scopeRepos.find((r) => r.id === repoId);
        const frozen =
          a.fromAttachedIssue === true && issue && target && explorationIssueInRepo(issue, target)
            ? structuredClone(issue)
            : undefined;
        return [
          {
            kind: a.kind,
            title: a.title,
            description: a.description,
            repoId,
            ...(referenceRepoIds.length > 0 ? { referenceRepoIds } : {}),
            ...(frozen ? { issue: frozen } : {}),
          },
        ];
      });
    return {
      refs,
      prompt: (history?: readonly { role: "user" | "assistant"; text: string }[]) =>
        exploreStatePrompt(history ? { ...state, history } : state),
      systemPrompt: exploreSystemPrompt(refs),
      actions,
    };
  }

  /**
   * Runs one turn. `repo` is the conversation's repo, or an exploration's home;
   * `scopeRepos` (explorations only) are its live scope repos, home first,
   * and `issue` the exploration's attached issue.
   */
  async function runTurn(
    entry: ChatEntry,
    repo: Repo,
    text: string,
    scopeRepos: readonly Repo[] | null = null,
    issue: ExplorationIssue | null = null,
  ): Promise<void> {
    const generation = entry.generation;
    const current = () => entry.generation === generation;
    const controller = new AbortController();
    entry.controller = controller;
    const cli = repo.defaultCli;
    /** Set when the CLI reported its usage limit; matters only if the run then fails. */
    let rateLimit: { resetsAt?: string } | undefined;
    /** The reply so far, and when it was last published. */
    let draft: string | null = null;
    let draftPublishedAt = 0;
    const publishDraft = () => {
      entry.draftTimer = null;
      if (!current()) return;
      draftPublishedAt = Date.now();
      update(entry, { draft });
    };
    /** Publishes a changed draft, throttled; the latest value always goes out. */
    const showDraft = (next: string | null) => {
      if (next === draft) return;
      draft = next;
      if (entry.draftTimer) return;
      const wait = draftPublishedAt + CHAT_DRAFT_THROTTLE_MS - Date.now();
      if (wait <= 0) publishDraft();
      else entry.draftTimer = setTimeout(publishDraft, wait);
    };
    /** Forgets the draft; the caller's own update clears the published one. */
    const dropDraft = () => {
      cancelDraft(entry);
      draft = null;
    };

    try {
      const adapter = adapters[cli];
      if (!adapter) throw new Error(`No adapter for the ${cli} CLI`);
      let exploring: ReturnType<typeof explorationTurn> | null = null;
      if (scopeRepos) {
        let read: TurnIssues = { issues: [], context: undefined };
        if (scopeIssues || (issue && attachedIssueContext)) {
          if (current()) update(entry, { activity: "Reading issues" });
          read = await readIssues(scopeRepos, issue, controller.signal);
          // Cleared, forgotten, reset or shut down while reading: never start the CLI.
          if (!current() || controller.signal.aborted) return;
          update(entry, { activity: null });
        }
        exploring = explorationTurn(scopeRepos, text, issue, read);
      }
      const repoTasks = exploring
        ? []
        : tasks.list().filter((t) => t.repoId === repo.id && t.archivedAt === null);
      const open = Object.fromEntries(repoTasks.map((t) => [t.id, openQuestions(t)]));
      // A task's conversation focuses that task, archived or not; the repo's has no focus.
      const focusTask = entry.state.taskId === null ? undefined : tasks.get(entry.state.taskId);
      // Only the repo's own conversation acts on registered repos. Decided by the
      // conversation, not by `focusTask`: a deleted task's conversation is still a task chat.
      const repoChat = entry.state.taskId === null && entry.scope.kind === "repo";
      // The focused task's worktree, when it is still on disk, so the agent can read it.
      const worktreePath =
        focusTask?.worktreePath && existsSync(focusTask.worktreePath)
          ? focusTask.worktreePath
          : null;
      const cwd = worktreePath ?? repo.path;
      const focus: ChatFocus | undefined = focusTask
        ? {
            task: focusTask,
            questions: open[focusTask.id] ?? openQuestions(focusTask),
            ...(worktreePath
              ? {
                  worktree: {
                    path: worktreePath,
                    branch: localBranchOf(focusTask),
                    base: focusTask.baseBranch ?? repo.defaultBranch,
                  },
                }
              : {}),
          }
        : undefined;
      const state = exploring
        ? null
        : {
            tasks: repoTasks,
            backlog: backlogItems.list(repo.id),
            questions: open,
            ...(focus ? { focus } : {}),
            memories: memories.relevant(
              repo.id,
              [text, focusTask?.title].filter(Boolean).join(" "),
            ),
            ...(repoChat ? { repos: repos.list().map(stateRepo), currentRepoId: repo.id } : {}),
            text,
          };
      // The user and assistant messages before the one being answered.
      const history = entry.state.messages
        .slice(0, -1)
        .flatMap((m) => (m.role === "error" ? [] : [{ role: m.role, text: m.text }]))
        .slice(-historyLimit);
      const model = modelFor(cli);
      const env = cliEnvFor(repo, cli);
      // A task's conversation reads the task's own reference repos, like its agents; the repo's
      // reads the repo's; an exploration's reads every other repo in scope.
      const refs = exploring
        ? exploring.refs
        : focusTask
          ? referenceReposFrom(repos, focusTask.repoId, focusTask.referenceRepoIds)
          : referenceReposOf(repos, repo.id);
      // A resumed session already holds the conversation.
      const promptFor = (resumed: boolean): string =>
        exploring
          ? exploring.prompt(resumed ? undefined : history)
          : chatStatePrompt(resumed ? state! : { ...state!, history });
      const systemPrompt = exploring
        ? exploring.systemPrompt
        : chatSystemPrompt(refs, { repoActions: repoChat });

      const attempt = async (resumeSessionId?: string): Promise<AgentResult> => {
        const run = adapter.run({
          cwd,
          prompt: promptFor(resumeSessionId !== undefined),
          systemPrompt,
          permissions: permissionsFor(
            cli,
            "read-only",
            {},
            refs.map((ref) => ref.path),
          ),
          jsonSchema: chatReplyJsonSchema(),
          streamPartial: true,
          signal: controller.signal,
          ...(model ? { model } : {}),
          ...(resumeSessionId ? { resumeSessionId } : {}),
          ...(env ? { env } : {}),
        });
        for await (const event of run) {
          if (!current()) continue;
          if (event.type === "session") {
            entry.sessionId = event.sessionId;
            entry.sessionCli = cli;
            entry.sessionCwd = cwd;
          }
          if (event.type === "rate-limit") {
            const resetsAt = rateLimit?.resetsAt ?? event.resetsAt;
            rateLimit = resetsAt ? { resetsAt } : {};
          }
          if (event.type === "partial") showDraft(draftReply(event));
          if (event.type === "tool-call-start") {
            // Prose written before a top-level tool call is not the reply.
            if (event.parentId === undefined) dropDraft();
            update(entry, {
              activity: activityFor(event.name, event.input),
              ...(event.parentId === undefined ? { draft: null } : {}),
            });
          }
        }
        return run.result;
      };

      // CLI sessions belong to a directory: Claude cannot resume one from elsewhere.
      const resumeSessionId =
        entry.sessionId &&
        entry.sessionCli === cli &&
        (entry.sessionCwd === null || entry.sessionCwd === cwd)
          ? entry.sessionId
          : undefined;
      let result: AgentResult;
      try {
        result = await attempt(resumeSessionId);
      } catch (error) {
        const lost =
          resumeSessionId !== undefined &&
          !controller.signal.aborted &&
          !rateLimit &&
          error instanceof AgentRunError &&
          error.reason === "session-missing";
        if (!lost) throw error;
        // The CLI no longer has the session: start a new one with the same message.
        if (current()) {
          entry.sessionId = null;
          dropDraft();
          if (entry.state.draft !== null) update(entry, { draft: null });
        }
        result = await attempt();
      }
      if (!current()) return;
      entry.sessionId = result.sessionId;
      entry.sessionCli = cli;
      entry.sessionCwd = cwd;
      const parsed = chatReplySchema.safeParse(result.structured);
      const reply = parsed.success
        ? message(
            "assistant",
            parsed.data.reply,
            (exploring
              ? exploring.actions(parsed.data.actions)
              : parsed.data.actions
                  // A task's chat is never offered actions on repos; drop any it proposes anyway.
                  .filter((a) => repoChat || a.kind !== "update-repo-env")
                  // Only explorations pick a create-task's repo and references.
                  .map(stripExplorationFields)
            ).map((a) => ({ ...a, id: randomUUID(), appliedAt: null })),
          )
        : message("assistant", result.text);
      dropDraft();
      markUnread(entry);
      append(entry, reply, {
        session: { sessionId: result.sessionId, cli },
        patch: { draft: null },
      });
    } catch (error) {
      if (!current()) return;
      const text = rateLimit
        ? `The ${cli} CLI hit its usage limit${rateLimit.resetsAt ? ` until ${rateLimit.resetsAt}` : ""}. Try again later.`
        : error instanceof Error
          ? error.message
          : "The chat agent failed";
      dropDraft();
      markUnread(entry);
      append(entry, message("error", text), { patch: { draft: null } });
    } finally {
      if (current()) {
        dropDraft();
        entry.controller = null;
        update(entry, { busy: false, activity: null, draft: null });
      }
    }
  }

  return {
    /**
     * A conversation; empty until the first message. Throws
     * {@link TaskNotFoundError} for a task that is not the repo's and
     * {@link ExplorationNotFoundError} for an unknown exploration.
     */
    get(scope: ChatScope): ChatState {
      return open(scope).state;
    },

    /** True while the conversation answers; reads only what is in memory. */
    isBusy(scope: ChatScope): boolean {
      return chats.get(keyOf(scope))?.state.busy ?? false;
    },

    /**
     * Sends a message and starts the agent's answer in the background.
     * `/clear` aborts any running answer and starts over; anything else is
     * refused with {@link ChatBusyError} while the conversation answers. A
     * task's conversation gets the task in full, and when it has a worktree on
     * disk the answer runs read-only in it; the repo's chat runs in the repo's
     * checkout. An exploration's runs in its home repo (the first scope repo
     * still registered) and reads the others; with none left it throws
     * {@link RepoNotFoundError}. Its first message names a still-default
     * exploration, and every message bumps its `updatedAt`.
     */
    send(scope: ChatScope, text: string): ChatState {
      const entry = open(scope);
      const trimmed = text.trim();
      if (trimmed === CHAT_CLEAR_COMMAND) {
        entry.controller?.abort();
        entry.controller = null;
        entry.generation += 1;
        cancelDraft(entry);
        entry.sessionId = null;
        entry.sessionCli = null;
        entry.sessionCwd = null;
        deleteConversation(entry);
        return update(entry, { busy: false, activity: null, draft: null, messages: [] });
      }
      if (entry.state.busy) throw new ChatBusyError();
      let repo: Repo;
      let scopeRepos: Repo[] | null = null;
      let issue: ExplorationIssue | null = null;
      if (scope.kind === "exploration") {
        const row = explorationOf(scope.explorationId);
        scopeRepos = liveScope(row);
        issue = row.issue ?? null;
        if (scopeRepos.length === 0) throw new RepoNotFoundError(row.repoIds[0]!);
        repo = scopeRepos[0]!;
        const firstMessage = !entry.state.messages.some((m) => m.role === "user");
        if (row.title === DEFAULT_EXPLORATION_TITLE && firstMessage) {
          explorations!.update(row.id, { title: explorationTitleFrom(trimmed) });
        } else {
          explorations!.touch(row.id);
        }
      } else {
        repo = repoOf(scope.repoId);
      }
      const state = append(entry, message("user", trimmed), {
        patch: { busy: true, activity: null, draft: null },
      });
      const turn: Promise<void> = runTurn(entry, repo, trimmed, scopeRepos, issue).finally(() => {
        if (entry.turn === turn) entry.turn = null;
      });
      entry.turn = turn;
      return state;
    },

    /**
     * Records that the user applied an action. Idempotent: a repeat keeps the
     * first `appliedAt`. Throws {@link ChatActionNotFoundError} for an action
     * not in the chat (e.g. after `/clear`).
     */
    markApplied(scope: ChatScope, actionId: string): ChatState {
      const entry = open(scope);
      const found = entry.state.messages.some((m) => m.actions.some((a) => a.id === actionId));
      if (!found) throw new ChatActionNotFoundError(actionId);
      const alreadyApplied = entry.state.messages.some((m) =>
        m.actions.some((a) => a.id === actionId && a.appliedAt !== null),
      );
      if (alreadyApplied) return entry.state;
      const appliedAt = new Date().toISOString();
      return update(entry, {
        messages: entry.state.messages.map((m) => {
          if (!m.actions.some((a) => a.id === actionId)) return m;
          const actions = m.actions.map((a) => (a.id === actionId ? { ...a, appliedAt } : a));
          storeActions(entry, m.id, actions);
          return { ...m, actions };
        }),
      });
    },

    /**
     * Adds an action to an assistant message, as if the agent had proposed it.
     * Allowed while the chat answers. Throws {@link ChatMessageNotFoundError}
     * for a message not in the chat (e.g. after `/clear`) or not from the assistant.
     */
    addAction(scope: ChatScope, messageId: string, proposal: ChatActionProposal): ChatState {
      const entry = open(scope);
      const target = entry.state.messages.find((m) => m.id === messageId);
      if (!target || target.role !== "assistant") throw new ChatMessageNotFoundError(messageId);
      const actions: ChatAction[] = [
        ...target.actions,
        { ...proposal, id: randomUUID(), appliedAt: null },
      ];
      storeActions(entry, target.id, actions);
      return update(entry, {
        messages: entry.state.messages.map((m) => (m.id === target.id ? { ...m, actions } : m)),
      });
    },

    /** Aborts every running answer and forgets every chat, e.g. before a data import. */
    reset(): void {
      for (const entry of chats.values()) {
        entry.generation += 1;
        cancelDraft(entry);
        entry.controller?.abort();
        entry.controller = null;
      }
      chats.clear();
      forgotten.clear();
      forgottenExplorations.clear();
    },

    /**
     * Ends a task's chat before the task is deleted: refuses new turns for it,
     * aborts its running turn and waits until that turn's CLI run has ended (so
     * nothing still runs in the worktree), then forgets the conversation. Its
     * stored messages go with the task.
     */
    async forgetTask(taskId: string): Promise<void> {
      forgotten.add(taskId);
      for (const [key, entry] of chats) {
        if (entry.state.taskId !== taskId) continue;
        entry.generation += 1;
        cancelDraft(entry);
        entry.controller?.abort();
        entry.controller = null;
        await entry.turn?.catch(() => undefined);
        chats.delete(key);
      }
    },

    /**
     * Ends an exploration's chat before it is deleted: refuses new turns,
     * aborts its running turn and waits until that turn's CLI run has ended,
     * then forgets the conversation. Its stored messages go with it.
     */
    async forgetExploration(explorationId: string): Promise<void> {
      forgottenExplorations.add(explorationId);
      const key = keyOf({ kind: "exploration", explorationId });
      const entry = chats.get(key);
      if (!entry) return;
      entry.generation += 1;
      cancelDraft(entry);
      entry.controller?.abort();
      entry.controller = null;
      await entry.turn?.catch(() => undefined);
      chats.delete(key);
    },

    /** Aborts every running answer; their results are dropped. */
    shutdown(): void {
      for (const entry of chats.values()) {
        entry.generation += 1;
        cancelDraft(entry);
        entry.controller?.abort();
        entry.controller = null;
      }
    },
  };
}
