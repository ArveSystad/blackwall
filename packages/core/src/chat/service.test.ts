import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_EXPLORATION_TITLE,
  MAX_TITLE_CHARS,
  type ChatAction,
  type ChatState,
  type ExplorationIssue,
  type Repo,
  type ServerEvent,
} from "@blackwall/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenedDatabase } from "../db/database.js";
import { openTestDatabase } from "../testing/index.js";
import type {
  AgentAdapter,
  AgentEvent,
  AgentResult,
  AgentRunOptions,
} from "../agents/adapters/types.js";
import { emptyUsage } from "../agents/adapters/types.js";
import type { ExploreStateIssue } from "../agents/prompts.js";
import { createRepositories, type Repositories } from "../db/repositories.js";
import { TaskNotFoundError } from "../pipeline/engine.js";
import { createFakeAdapter, type FakeAdapter, type FakeScript } from "../pipeline/fake-adapter.js";
import { ExplorationNotFoundError } from "../explorations/errors.js";
import { RepoNotFoundError } from "../repos/service.js";
import {
  CHAT_DRAFT_THROTTLE_MS,
  ChatActionNotFoundError,
  ChatBusyError,
  ChatMessageNotFoundError,
  createChatService,
  ISSUE_FETCH_TIMEOUT_MS,
  explorationTitleFrom,
  repoChatScope,
  type ChatScope,
  type ChatService,
  type ChatServiceOptions,
} from "./service.js";

let opened: OpenedDatabase;
let r: Repositories;
let repoId: string;
let otherRepoId: string;
let events: ServerEvent[];
let adapter: FakeAdapter;
let chat: ChatService;
let script: (call: number) => FakeScript;
let worktree: string;

beforeEach(() => {
  opened = openTestDatabase(":memory:");
  r = createRepositories(opened.db);
  repoId = r.repos.create({ path: "/code/app", name: "app" }).id;
  otherRepoId = r.repos.create({ path: "/code/other", name: "other" }).id;
  events = [];
  script = () => ({ structured: { reply: "Hello", actions: [] } });
  adapter = createFakeAdapter("claude", (_options, call) => script(call));
  chat = createService();
  worktree = mkdtempSync(join(tmpdir(), "blackwall-chat-test-"));
});

/** A chat service on the shared database; a second one stands in for a server restart. */
function createService({
  cli = adapter,
  ...options
}: {
  historyLimit?: number;
  cli?: AgentAdapter;
  memories?: Pick<Repositories["memories"], "relevant">;
  scopeIssues?: ChatServiceOptions["scopeIssues"];
  attachedIssueContext?: ChatServiceOptions["attachedIssueContext"];
} = {}): ChatService {
  return createChatService({
    adapters: { claude: cli, copilot: cli },
    repos: r.repos,
    tasks: r.tasks,
    questions: r.grillQuestions,
    backlogItems: r.backlogItems,
    memories: { relevant: () => [] },
    messages: r.chatMessages,
    explorations: r.explorations,
    explorationMessages: r.explorationMessages,
    modelFor: () => "planner-model",
    publish: (event) => events.push(event),
    ...options,
  });
}

/** Stops the current service and starts a new one, as a restart would. */
function restart(options: { historyLimit?: number } = {}): void {
  chat.shutdown();
  chat = createService(options);
}

afterEach(() => {
  chat.shutdown();
  opened.close();
  rmSync(worktree, { recursive: true, force: true });
});

/** Resolves once the repo's chat, or the task's when `taskId` is given, is idle again. */
async function idle(id = repoId, taskId?: string): Promise<ChatState> {
  for (let i = 0; i < 100 && chat.get(repoChatScope(id, taskId)).busy; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return chat.get(repoChatScope(id, taskId));
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function addTask(title: string, repo: string) {
  return r.tasks.create({
    title,
    origin: { kind: "free-text" },
    repoId: repo,
    freeText: `Do ${title}`,
    agents: {},
    status: "running",
  });
}

/** A run the test drives: it streams what the test emits and ends when the test finishes it. */
interface DrivenRun {
  options: AgentRunOptions;
  emit: (event: AgentEvent) => void;
  finish: (structured: unknown) => void;
}

/** An adapter whose runs the test drives event by event. */
function drivenAdapter(): { adapter: AgentAdapter; runs: DrivenRun[] } {
  const runs: DrivenRun[] = [];
  const adapter: AgentAdapter = {
    cli: "claude",
    run(options) {
      const queue: AgentEvent[] = [];
      let wake: (() => void) | undefined;
      let done = false;
      let resolve: (result: AgentResult) => void = () => undefined;
      const result = new Promise<AgentResult>((res) => (resolve = res));
      runs.push({
        options,
        emit(event) {
          queue.push(event);
          wake?.();
        },
        finish(structured) {
          resolve({ sessionId: "driven", text: "", structured, usage: emptyUsage() });
          done = true;
          wake?.();
        },
      });
      return {
        result,
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const event = queue.shift();
            if (event) {
              yield event;
              continue;
            }
            if (done) return;
            await new Promise<void>((res) => (wake = res));
            wake = undefined;
          }
        },
      };
    },
  };
  return { adapter, runs };
}

/** The drafts published so far, in order. */
const drafts = () =>
  events.flatMap((e) => (e.type === "chat.upserted" ? [e.payload.chat.draft] : []));

describe("chat service drafts", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const partial = (json: string): AgentEvent => ({ type: "partial", text: json, json: true });

  it("publishes the streamed reply as a throttled draft, then the final reply", async () => {
    const { adapter: driven, runs } = drivenAdapter();
    chat = createService({ cli: driven });
    chat.send(repoChatScope(repoId), "Hi");
    const run = runs[0]!;
    expect(run.options.streamPartial).toBe(true);

    run.emit(partial('{"reply":"Hel'));
    await tick();
    expect(chat.get(repoChatScope(repoId)).draft).toBe("Hel");
    run.emit(partial('{"reply":"Hello'));
    run.emit(partial('{"reply":"Hello wor'));
    await tick();
    // Throttled: the newer drafts wait for the next slot.
    expect(chat.get(repoChatScope(repoId)).draft).toBe("Hel");
    vi.advanceTimersByTime(CHAT_DRAFT_THROTTLE_MS);
    expect(chat.get(repoChatScope(repoId)).draft).toBe("Hello wor");
    expect(drafts().filter((d) => d !== null)).toEqual(["Hel", "Hello wor"]);

    run.emit(partial('{"reply":"Hello world"'));
    await tick();
    run.finish({ reply: "Hello world", actions: [] });
    const state = await idle();
    expect(state.draft).toBeNull();
    expect(state.messages.at(-1)).toMatchObject({ role: "assistant", text: "Hello world" });
    // The pending draft never goes out after the final reply.
    vi.advanceTimersByTime(CHAT_DRAFT_THROTTLE_MS);
    expect(drafts().at(-1)).toBeNull();
    expect(chat.get(repoChatScope(repoId)).draft).toBeNull();
  });

  it("drops the draft when a top-level tool call starts, but not a sub-agent's", async () => {
    const { adapter: driven, runs } = drivenAdapter();
    chat = createService({ cli: driven });
    chat.send(repoChatScope(repoId), "Hi");
    const run = runs[0]!;
    run.emit({ type: "partial", text: "Let me look.", json: false });
    await tick();
    expect(chat.get(repoChatScope(repoId)).draft).toBe("Let me look.");
    run.emit({ type: "tool-call-start", id: "t1", name: "Read", input: {}, parentId: "a1" });
    await tick();
    expect(chat.get(repoChatScope(repoId)).draft).toBe("Let me look.");
    run.emit({ type: "tool-call-start", id: "t2", name: "Grep", input: { pattern: "x" } });
    await tick();
    expect(chat.get(repoChatScope(repoId))).toMatchObject({ draft: null, activity: "Grep · x" });
    run.finish({ reply: "Found it", actions: [] });
    await idle();
  });

  it("clears the draft on /clear and drops the old turn's late partials", async () => {
    const { adapter: driven, runs } = drivenAdapter();
    chat = createService({ cli: driven });
    chat.send(repoChatScope(repoId), "Hi");
    const run = runs[0]!;
    run.emit(partial('{"reply":"Hel'));
    await tick();
    run.emit(partial('{"reply":"Hello'));
    await tick();

    expect(chat.send(repoChatScope(repoId), "/clear")).toMatchObject({ draft: null, messages: [] });
    run.emit(partial('{"reply":"Hello there'));
    await tick();
    vi.advanceTimersByTime(CHAT_DRAFT_THROTTLE_MS * 2);
    run.finish({ reply: "Hello there", actions: [] });
    await tick();
    expect(chat.get(repoChatScope(repoId))).toMatchObject({ draft: null, messages: [] });
    expect(drafts().at(-1)).toBeNull();
  });
});

describe("chat service", () => {
  it("starts a read-only session in the checkout, then resumes it", async () => {
    chat.send(repoChatScope(repoId), "What does this repo do?");
    const first = await idle();
    expect(first.draft).toBeNull();
    expect(first.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "What does this repo do?"],
      ["assistant", "Hello"],
    ]);
    chat.send(repoChatScope(repoId), "And the tests?");
    await idle();

    const [one, two] = adapter.calls.map((c) => c.options);
    expect(one).toMatchObject({ cwd: "/code/app", model: "planner-model" });
    expect(one?.permissions.profile).toBe("read-only");
    expect(one?.jsonSchema).toBeDefined();
    expect(one?.systemPrompt).toContain("## Actions contract");
    expect(one?.resumeSessionId).toBeUndefined();
    expect(two?.resumeSessionId).toBe("fake-1");
  });

  describe("actions on repos", () => {
    const envAction = {
      kind: "update-repo-env",
      repoId: "",
      cli: "claude",
      set: [{ name: "FOO", value: "bar" }],
    };
    const createAction = { kind: "create-task", title: "Docs", description: "Write docs" };

    beforeEach(() => {
      r.repos.update(repoId, {
        remoteUrl: "git@github.com:acme/app.git",
        cliEnv: { claude: { SECRET_TOKEN: "s3cr3t-value" } },
      });
      script = () => ({
        structured: {
          reply: "Proposed",
          actions: [{ ...envAction, repoId: otherRepoId }, createAction],
        },
      });
    });

    it("lists every repo with env names but no values in the repo chat, and keeps its env actions", async () => {
      chat.send(repoChatScope(repoId), "Add FOO=bar to the Claude env of every repo");
      const state = await idle();
      const { prompt, systemPrompt } = adapter.calls[0]!.options;
      expect(prompt).toContain("### Repositories");
      expect(prompt).toContain(
        `- \`${repoId}\` app (this repo) · host github.com · default cli claude · env claude: SECRET_TOKEN;`,
      );
      expect(prompt).toContain(`- \`${otherRepoId}\` other · host none`);
      expect(prompt).not.toContain("s3cr3t-value");
      expect(systemPrompt).not.toContain("s3cr3t-value");
      expect(systemPrompt).toContain("`update-repo-env`");
      expect(state.messages.at(-1)!.actions.map((a) => a.kind)).toEqual([
        "update-repo-env",
        "create-task",
      ]);
    });

    it("gives a task's chat no repos and drops env actions it proposes", async () => {
      const task = addTask("Fix login", repoId);
      chat.send(repoChatScope(repoId, task.id), "Change the env");
      const state = await idle(repoId, task.id);
      const { prompt, systemPrompt } = adapter.calls[0]!.options;
      expect(prompt).not.toContain("### Repositories");
      expect(prompt).not.toContain("SECRET_TOKEN");
      expect(systemPrompt).not.toContain("update-repo-env");
      expect(state.messages.at(-1)!.actions.map((a) => a.kind)).toEqual(["create-task"]);
    });

    it("keeps a deleted task's chat a task chat", async () => {
      const task = addTask("Gone", repoId);
      let deleted = false;
      chat.shutdown();
      chat = createChatService({
        adapters: { claude: adapter },
        repos: r.repos,
        // The task disappears once the turn starts reading the repo's tasks.
        tasks: {
          list: () => {
            deleted = true;
            return r.tasks.list();
          },
          get: (id) => (deleted && id === task.id ? undefined : r.tasks.get(id)),
        },
        questions: r.grillQuestions,
        backlogItems: r.backlogItems,
        memories: { relevant: () => [] },
        messages: r.chatMessages,
        modelFor: () => undefined,
        publish: () => undefined,
      });
      chat.send(repoChatScope(repoId, task.id), "Change the env");
      for (let i = 0; i < 100 && r.chatMessages.list(repoId, task.id).length < 2; i++) await tick();
      const { prompt, systemPrompt } = adapter.calls[0]!.options;
      expect(prompt).not.toContain("## Focused task");
      expect(prompt).not.toContain("### Repositories");
      expect(systemPrompt).not.toContain("update-repo-env");
      const reply = r.chatMessages.list(repoId, task.id).at(-1)!;
      expect(reply.role).toBe("assistant");
      expect(reply.actions.map((a) => a.kind)).toEqual(["create-task"]);
    });
  });

  it("passes the repo's CLI env to its chat runs, and no env when the repo has none", async () => {
    r.repos.update(repoId, { cliEnv: { claude: { CLAUDE_CONFIG_DIR: "/second" } } });
    chat.send(repoChatScope(repoId), "What does this repo do?");
    await idle();
    expect(adapter.calls[0]!.options.env).toEqual({ CLAUDE_CONFIG_DIR: "/second" });

    r.repos.update(repoId, { cliEnv: {} });
    chat.send(repoChatScope(repoId), "And the tests?");
    await idle();
    expect("env" in adapter.calls[1]!.options).toBe(false);
  });

  it("lets the chat read the repo's reference repos whose folders exist", async () => {
    const lib = r.repos.create({ path: tmpdir(), name: "lib" });
    // "/code/other" does not exist, so it is skipped.
    r.repos.update(repoId, { referenceRepoIds: [lib.id, otherRepoId] });
    chat.send(repoChatScope(repoId), "What does lib export?");
    await idle();

    const options = adapter.calls[0]?.options;
    expect(options?.permissions.readDirs).toEqual([tmpdir()]);
    expect(options?.systemPrompt).toContain(`- lib: ${tmpdir()}`);
    expect(options?.systemPrompt).not.toContain("/code/other");
  });

  it("reads the task's own reference repos in its chat, not the repo's", async () => {
    const lib = r.repos.create({ path: tmpdir(), name: "lib" });
    const docs = r.repos.create({ path: worktree, name: "docs" });
    r.repos.update(repoId, { referenceRepoIds: [lib.id] });
    const task = r.tasks.create({
      title: "Write guide",
      origin: { kind: "free-text" },
      repoId,
      freeText: "Do Write guide",
      agents: {},
      status: "running",
      referenceRepoIds: [docs.id],
    });
    const bare = addTask("No refs", repoId);

    chat.send(repoChatScope(repoId, task.id), "What does docs say?");
    await idle(repoId, task.id);
    const inTask = adapter.calls[0]?.options;
    expect(inTask?.permissions.readDirs).toEqual([worktree]);
    expect(inTask?.systemPrompt).toContain(`- docs: ${worktree}`);
    expect(inTask?.systemPrompt).not.toContain("- lib:");

    chat.send(repoChatScope(repoId), "And lib?");
    await idle();
    expect(adapter.calls[1]?.options.permissions.readDirs).toEqual([tmpdir()]);

    // A task without reference repos reads none, even though the repo has some.
    chat.send(repoChatScope(repoId, bare.id), "Anything?");
    await idle(repoId, bare.id);
    expect(adapter.calls[2]?.options.permissions.readDirs).toEqual([]);
  });

  it("lists only this repo's unarchived tasks and backlog in the prompt", async () => {
    const mine = addTask("Add dark mode", repoId);
    const archived = addTask("Old work", repoId);
    r.tasks.update(archived.id, { archivedAt: new Date() });
    addTask("Foreign task", otherRepoId);
    r.backlogItems.insert({
      repoId,
      title: "Write docs",
      origin: { kind: "free-text" },
      freeText: "Document the API",
    });
    r.backlogItems.insert({
      repoId: otherRepoId,
      title: "Foreign item",
      origin: { kind: "free-text" },
      freeText: "x",
    });

    chat.send(repoChatScope(repoId), "What is going on?");
    await idle();
    const prompt = adapter.calls[0]!.options.prompt;
    expect(prompt).toContain("## Blackwall state");
    expect(prompt).toContain(`\`${mine.id}\` Add dark mode`);
    expect(prompt).toContain("Write docs");
    expect(prompt).toContain("Document the API");
    expect(prompt).not.toContain("Old work");
    expect(prompt).not.toContain("Foreign");
    expect(prompt.endsWith("What is going on?")).toBe(true);
    expect(prompt).not.toContain("## Focused task");
  });

  it("gives the task in full in its own chat", async () => {
    const failed = addTask("Fix login", repoId);
    r.tasks.update(failed.id, {
      status: "failed",
      error: "pnpm install failed: ENOTFOUND",
      plan: "## Plan\nSwap the hash",
    });

    chat.send(repoChatScope(repoId, failed.id), "Why did this fail?");
    await idle(repoId, failed.id);
    const prompt = adapter.calls[0]!.options.prompt;
    const focus = prompt.slice(prompt.indexOf("## Focused task"));
    expect(focus).toContain("This conversation is about this task");
    expect(focus).toContain(`- id \`${failed.id}\``);
    expect(focus).toContain("### Error\n\npnpm install failed: ENOTFOUND");
    expect(focus).toContain("### Plan\n\n## Plan\nSwap the hash");
  });

  it("gives the memories relevant to the message and the focused task", async () => {
    const task = addTask("Fix login", repoId);
    const note = r.memories.create({ repoId, kind: "pitfall", text: "Sessions expire in tests" });
    const relevant = vi.fn(() => [note]);
    chat.shutdown();
    chat = createService({ memories: { relevant } });

    chat.send(repoChatScope(repoId, task.id), "Why do sessions break?");
    await idle(repoId, task.id);
    const prompt = adapter.calls[0]!.options.prompt;
    expect(prompt).toContain("## What blackwall remembers about this repo");
    expect(prompt).toContain("- [pitfall] Sessions expire in tests");
    expect(relevant).toHaveBeenCalledWith(
      repoId,
      expect.stringContaining("Why do sessions break?"),
    );
    expect(relevant).toHaveBeenCalledWith(repoId, expect.stringContaining("Fix login"));
  });

  it("keeps a task's chat apart from the repo's and publishes it with the task id", async () => {
    const task = addTask("Fix login", repoId);
    chat.send(repoChatScope(repoId), "Repo question");
    await idle();
    events = [];
    chat.send(repoChatScope(repoId, task.id), "Task question");
    const state = await idle(repoId, task.id);

    expect(state.taskId).toBe(task.id);
    expect(state.messages.map((m) => m.text)).toEqual(["Task question", "Hello"]);
    expect(chat.get(repoChatScope(repoId)).taskId).toBeNull();
    expect(chat.get(repoChatScope(repoId)).messages.map((m) => m.text)).toEqual([
      "Repo question",
      "Hello",
    ]);
    expect(r.chatMessages.list(repoId, task.id)).toEqual(state.messages);
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(
      events.every((e) => e.type === "chat.upserted" && e.payload.chat.taskId === task.id),
    ).toBe(true);
    // The task chat's turn carries no repo chat history and starts its own session.
    expect(adapter.calls[1]!.options.resumeSessionId).toBeUndefined();
    expect(adapter.calls[1]!.options.prompt).not.toContain("Repo question");
  });

  it("never focuses a task in the repo's chat", async () => {
    const task = addTask("Fix login", repoId);
    r.tasks.update(task.id, { worktreePath: worktree, branch: "agent/fix-login" });
    chat.send(repoChatScope(repoId), "Why?");
    await idle();
    const call = adapter.calls[0]!.options;
    expect(call.prompt).not.toContain("## Focused task");
    expect(call.cwd).toBe("/code/app");
  });

  it("focuses an archived task in its own chat", async () => {
    const archived = addTask("Old work", repoId);
    r.tasks.update(archived.id, { archivedAt: new Date() });
    chat.send(repoChatScope(repoId, archived.id), "What happened here?");
    await idle(repoId, archived.id);
    const prompt = adapter.calls[0]!.options.prompt;
    expect(prompt.slice(prompt.indexOf("## Focused task"))).toContain(`- id \`${archived.id}\``);
  });

  it("refuses a task of another repo or an unknown task", () => {
    const foreign = addTask("Foreign task", otherRepoId);
    for (const id of [foreign.id, "nope"]) {
      expect(() => chat.get(repoChatScope(repoId, id))).toThrow(TaskNotFoundError);
      expect(() => chat.send(repoChatScope(repoId, id), "Why?")).toThrow(TaskNotFoundError);
      expect(() => chat.markApplied(repoChatScope(repoId, id), "a1")).toThrow(TaskNotFoundError);
      expect(() =>
        chat.addAction(repoChatScope(repoId, id), "m1", { kind: "stop-task", taskId: "t1" }),
      ).toThrow(TaskNotFoundError);
    }
    expect(adapter.calls).toEqual([]);
    expect(r.chatMessages.list(repoId, null)).toEqual([]);
  });

  it("runs read-only in the task's worktree", async () => {
    const task = addTask("Fix login", repoId);
    r.tasks.update(task.id, { worktreePath: worktree, branch: "agent/fix-login" });

    chat.send(repoChatScope(repoId, task.id), "Why did the checks fail?");
    await idle(repoId, task.id);
    const call = adapter.calls[0]!.options;
    expect(call.cwd).toBe(worktree);
    expect(call.permissions.profile).toBe("read-only");
    expect(call.prompt).toContain(
      `- worktree \`${worktree}\` (the current directory) · branch \`agent/fix-login\` · forked from \`main\``,
    );
  });

  it("runs in the checkout when the task has no worktree on disk", async () => {
    const none = addTask("No worktree", repoId);
    const gone = addTask("Removed worktree", repoId);
    r.tasks.update(gone.id, { worktreePath: join(worktree, "missing"), branch: "agent/gone" });
    for (const id of [none.id, gone.id]) {
      chat.send(repoChatScope(repoId, id), "Why?");
      await idle(repoId, id);
    }
    for (const call of adapter.calls) {
      expect(call.options.cwd).toBe("/code/app");
      expect(call.options.prompt).toContain("## Focused task");
      expect(call.options.prompt).not.toContain("- worktree");
    }
  });

  it("resumes each conversation's own session", async () => {
    const task = addTask("Fix login", repoId);
    r.tasks.update(task.id, { worktreePath: worktree, branch: "agent/fix-login" });

    chat.send(repoChatScope(repoId), "Hi");
    await idle();
    chat.send(repoChatScope(repoId, task.id), "Look at the task");
    await idle(repoId, task.id);
    chat.send(repoChatScope(repoId, task.id), "And the diff?");
    await idle(repoId, task.id);
    chat.send(repoChatScope(repoId), "Back to the repo");
    await idle();

    const [, task1, task2, repo2] = adapter.calls.map((c) => c.options);
    expect(task1?.cwd).toBe(worktree);
    expect(task1?.resumeSessionId).toBeUndefined();
    expect(task2?.resumeSessionId).toBe("fake-2");
    expect(task2?.prompt).not.toContain("## Earlier conversation");
    expect(repo2?.cwd).toBe("/code/app");
    expect(repo2?.resumeSessionId).toBe("fake-1");

    restart();
    chat.send(repoChatScope(repoId, task.id), "After a restart");
    await idle(repoId, task.id);
    expect(adapter.calls.at(-1)!.options.resumeSessionId).toBe("fake-2");
  });

  it("clears only the task's chat on /clear there", async () => {
    const task = addTask("Fix login", repoId);
    chat.send(repoChatScope(repoId), "Repo question");
    await idle();
    chat.send(repoChatScope(repoId, task.id), "Task question");
    await idle(repoId, task.id);

    chat.send(repoChatScope(repoId, task.id), "/clear");
    expect(chat.get(repoChatScope(repoId, task.id)).messages).toEqual([]);
    expect(r.chatMessages.list(repoId, task.id)).toEqual([]);
    expect(chat.get(repoChatScope(repoId)).messages).toHaveLength(2);
    expect(r.chatMessages.list(repoId, null)).toHaveLength(2);
  });

  it("answers in the repo's chat and a task's at the same time", async () => {
    const task = addTask("Fix login", repoId);
    script = () => ({ hang: true });
    chat.send(repoChatScope(repoId), "Long repo question");
    chat.send(repoChatScope(repoId, task.id), "Long task question");
    expect(chat.get(repoChatScope(repoId)).busy).toBe(true);
    expect(chat.get(repoChatScope(repoId, task.id)).busy).toBe(true);
    expect(adapter.calls).toHaveLength(2);
  });

  it("forgetTask ends the task's turn and waits for its run before returning", async () => {
    const task = addTask("Fix login", repoId);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // Like a CLI that takes a while to exit after the kill.
    const slow: AgentAdapter = {
      cli: "claude",
      run(options) {
        const run = adapter.run(options);
        return {
          result: run.result.finally(() => released),
          [Symbol.asyncIterator]: () => run[Symbol.asyncIterator](),
        };
      },
    };
    chat.shutdown();
    chat = createService({ cli: slow });
    script = () => ({ hang: true });
    chat.send(repoChatScope(repoId, task.id), "Long question");
    chat.send(repoChatScope(repoId), "Repo question");

    let forgotten = false;
    const forgetting = chat.forgetTask(task.id).then(() => (forgotten = true));
    for (let i = 0; i < 5; i++) await tick();
    expect(adapter.calls[0]!.options.signal?.aborted).toBe(true);
    expect(adapter.calls[1]!.options.signal?.aborted).toBe(false);
    expect(forgotten).toBe(false);

    release();
    await forgetting;
    expect(r.chatMessages.list(repoId, task.id).map((m) => m.role)).toEqual(["user"]);
    expect(() => chat.send(repoChatScope(repoId, task.id), "Again")).toThrow(TaskNotFoundError);
    expect(() => chat.get(repoChatScope(repoId, task.id))).toThrow(TaskNotFoundError);
    expect(chat.get(repoChatScope(repoId)).busy).toBe(true);
  });

  it("forgetTask is a no-op for a task without a chat", async () => {
    const task = addTask("Fix login", repoId);
    await chat.forgetTask(task.id);
    expect(() => chat.get(repoChatScope(repoId, task.id))).toThrow(TaskNotFoundError);
    chat.reset();
    expect(chat.get(repoChatScope(repoId, task.id)).messages).toEqual([]);
  });

  it("lists the open questions of a task at the questions gate", async () => {
    const grilled = addTask("Add export", repoId);
    r.tasks.update(grilled.id, { status: "needs-you", stage: "plan-review", gate: "questions" });
    const open = r.grillQuestions.create({ taskId: grilled.id, question: "Zip or tar?" });
    r.grillQuestions.markNeedsHuman(open.id);
    const done = r.grillQuestions.create({ taskId: grilled.id, question: "Which folder?" });
    r.grillQuestions.markNeedsHuman(done.id);
    r.grillQuestions.answer(done.id, "exports/", "user");
    r.grillQuestions.create({ taskId: grilled.id, question: "Planner's to answer" });

    chat.send(repoChatScope(repoId, grilled.id), "What should I answer?");
    await idle(repoId, grilled.id);
    const prompt = adapter.calls[0]!.options.prompt;
    expect(prompt).toContain(`  - question \`${open.id}\`: Zip or tar?`);
    expect(prompt).toContain(`### Open questions for the user\n\n- \`${open.id}\` Zip or tar?`);
    expect(prompt).not.toContain("Which folder?");
    expect(prompt).not.toContain("Planner's to answer");
  });

  it("stores proposed actions with their own ids, unapplied, and keeps message ids stable", async () => {
    script = () => ({
      structured: {
        reply: "Here you go",
        actions: [
          { kind: "create-task", title: "Add tests", description: "Cover the parser" },
          { kind: "stop-task", taskId: "t1" },
        ],
      },
    });
    chat.send(repoChatScope(repoId), "Plan it");
    const state = await idle();
    const reply = state.messages[1]!;
    expect(reply.actions).toMatchObject([
      { kind: "create-task", title: "Add tests", appliedAt: null },
      { kind: "stop-task", taskId: "t1", appliedAt: null },
    ]);
    const ids = reply.actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(2);

    const published = events.flatMap((e) => (e.type === "chat.upserted" ? [e.payload.chat] : []));
    const userIds = new Set(published.flatMap((s) => s.messages.slice(0, 1).map((m) => m.id)));
    expect(userIds.size).toBe(1);
    expect(published.at(-1)).toEqual(state);
  });

  it("falls back to the text when the structured output is missing or invalid", async () => {
    script = () => ({ text: "Plain answer", structured: { reply: 3 } });
    chat.send(repoChatScope(repoId), "Hi");
    const state = await idle();
    expect(state.messages[1]).toMatchObject({
      role: "assistant",
      text: "Plain answer",
      actions: [],
    });
  });

  it("refuses a message while answering, but /clear aborts and drops the late result", async () => {
    script = () => ({ hang: true });
    chat.send(repoChatScope(repoId), "Long question");
    expect(chat.get(repoChatScope(repoId)).busy).toBe(true);
    expect(() => chat.send(repoChatScope(repoId), "Another")).toThrow(ChatBusyError);

    const cleared = chat.send(repoChatScope(repoId), " /clear ");
    expect(cleared).toMatchObject({ busy: false, activity: null, draft: null, messages: [] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(chat.get(repoChatScope(repoId)).messages).toEqual([]);
    expect(adapter.calls[0]!.options.signal?.aborted).toBe(true);

    // A fresh session after the clear.
    script = () => ({ structured: { reply: "Fresh", actions: [] } });
    chat.send(repoChatScope(repoId), "Again");
    await idle();
    expect(adapter.calls[1]!.options.resumeSessionId).toBeUndefined();
  });

  it("retries a lost session once without resuming", async () => {
    chat.send(repoChatScope(repoId), "First");
    await idle();
    script = (call) =>
      call === 1 ? { missingSession: true } : { structured: { reply: "Back", actions: [] } };
    chat.send(repoChatScope(repoId), "Second");
    const state = await idle();
    expect(adapter.calls.map((c) => c.options.resumeSessionId)).toEqual([
      undefined,
      "fake-1",
      undefined,
    ]);
    expect(state.messages.at(-1)).toMatchObject({ role: "assistant", text: "Back" });
  });

  it("turns a failure or a usage limit into an error message", async () => {
    script = () => ({ fail: "CLI crashed" });
    chat.send(repoChatScope(repoId), "Hi");
    let state = await idle();
    expect(state.messages.at(-1)).toMatchObject({ role: "error", text: "CLI crashed" });

    script = () => ({ rateLimit: { resetsAt: "2026-10-14T12:00:00.000Z" } });
    chat.send(repoChatScope(repoId), "Hi again");
    state = await idle();
    expect(state.messages.at(-1)?.role).toBe("error");
    expect(state.messages.at(-1)?.text).toContain("usage limit until 2026-10-14T12:00:00.000Z");
    expect(state.busy).toBe(false);
  });

  it("publishes chat.upserted for the repo", async () => {
    chat.send(repoChatScope(repoId), "Hi");
    await idle();
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(
      events.every((e) => e.type === "chat.upserted" && e.payload.chat.repoId === repoId),
    ).toBe(true);
  });

  it("marks an action applied once, and refuses unknown or cleared actions", async () => {
    script = () => ({
      structured: { reply: "Ok", actions: [{ kind: "resume-task", taskId: "t1" }] },
    });
    chat.send(repoChatScope(repoId), "Resume it");
    const actionId = (await idle()).messages[1]!.actions[0]!.id;
    events = [];

    const applied = chat.markApplied(repoChatScope(repoId), actionId);
    const appliedAt = applied.messages[1]!.actions[0]!.appliedAt;
    expect(appliedAt).not.toBeNull();
    expect(events).toEqual([{ type: "chat.upserted", payload: { chat: applied } }]);

    const again = chat.markApplied(repoChatScope(repoId), actionId);
    expect(again.messages[1]!.actions[0]!.appliedAt).toBe(appliedAt);

    expect(() => chat.markApplied(repoChatScope(repoId), "nope")).toThrow(ChatActionNotFoundError);
    chat.send(repoChatScope(repoId), "/clear");
    expect(() => chat.markApplied(repoChatScope(repoId), actionId)).toThrow(
      ChatActionNotFoundError,
    );
  });

  it("adds an action to an assistant message, stores it and publishes it", async () => {
    chat.send(repoChatScope(repoId), "Hi");
    const [user, assistant] = (await idle()).messages;
    events = [];

    const state = chat.addAction(repoChatScope(repoId), assistant!.id, {
      kind: "create-task",
      title: "T",
      description: "D",
    });
    const action = state.messages[1]!.actions[0]!;
    expect(action).toMatchObject({ kind: "create-task", title: "T", description: "D" });
    expect(action.id).toEqual(expect.any(String));
    expect(action.appliedAt).toBeNull();
    expect(events).toEqual([{ type: "chat.upserted", payload: { chat: state } }]);
    expect(r.chatMessages.list(repoId, null)).toEqual(state.messages);

    restart();
    expect(chat.get(repoChatScope(repoId)).messages).toEqual(state.messages);
    const applied = chat.markApplied(repoChatScope(repoId), action.id);
    expect(applied.messages[1]!.actions[0]!.appliedAt).not.toBeNull();

    const proposal = { kind: "stop-task", taskId: "t1" } as const;
    expect(() => chat.addAction(repoChatScope(repoId), "nope", proposal)).toThrow(
      ChatMessageNotFoundError,
    );
    expect(() => chat.addAction(repoChatScope(repoId), user!.id, proposal)).toThrow(
      ChatMessageNotFoundError,
    );
    expect(() => chat.addAction(repoChatScope("nope"), assistant!.id, proposal)).toThrow(
      RepoNotFoundError,
    );
    chat.send(repoChatScope(repoId), "/clear");
    expect(() => chat.addAction(repoChatScope(repoId), assistant!.id, proposal)).toThrow(
      ChatMessageNotFoundError,
    );
  });

  it("keeps an action added while a turn runs", async () => {
    chat.send(repoChatScope(repoId), "Hi");
    const assistantId = (await idle()).messages[1]!.id;
    script = () => ({ structured: { reply: "Later", actions: [] } });
    chat.send(repoChatScope(repoId), "More");
    expect(chat.get(repoChatScope(repoId)).busy).toBe(true);

    chat.addAction(repoChatScope(repoId), assistantId, {
      kind: "create-task",
      title: "T",
      description: "D",
    });
    const state = await idle();
    expect(state.messages.map((m) => m.text)).toEqual(["Hi", "Hello", "More", "Later"]);
    expect(state.messages[1]!.actions).toMatchObject([{ kind: "create-task", title: "T" }]);
    expect(r.chatMessages.list(repoId, null)).toEqual(state.messages);
  });

  it("reset aborts running answers and reloads every chat from the database", async () => {
    chat.send(repoChatScope(otherRepoId), "Hi");
    await idle(otherRepoId);
    script = () => ({ hang: true });
    chat.send(repoChatScope(repoId), "Long question");

    // Stands in for a data import replacing the stored rows.
    r.chatMessages.deleteConversation(otherRepoId, null);
    chat.reset();
    await new Promise((resolve) => setImmediate(resolve));
    expect(adapter.calls[1]!.options.signal?.aborted).toBe(true);
    expect(chat.get(repoChatScope(repoId))).toMatchObject({ busy: false });
    expect(chat.get(repoChatScope(repoId)).messages).toEqual(r.chatMessages.list(repoId, null));
    expect(chat.get(repoChatScope(otherRepoId)).messages).toEqual([]);

    // The next message starts a fresh session.
    script = () => ({ structured: { reply: "Fresh", actions: [] } });
    chat.send(repoChatScope(otherRepoId), "Again");
    await idle(otherRepoId);
    expect(adapter.calls[2]!.options.resumeSessionId).toBeUndefined();
  });

  it("stores the conversation as it goes", async () => {
    script = () => ({
      structured: { reply: "Done", actions: [{ kind: "resume-task", taskId: "t1" }] },
    });
    chat.send(repoChatScope(repoId), "Resume it");
    const state = await idle();
    expect(r.chatMessages.list(repoId, null)).toEqual(state.messages);
    expect(r.chatMessages.latestSession(repoId, null)).toEqual({
      sessionId: "fake-1",
      cli: "claude",
    });
  });

  it("reloads the conversation and resumes its session after a restart", async () => {
    script = () => ({
      structured: { reply: "Ok", actions: [{ kind: "resume-task", taskId: "t1" }] },
    });
    chat.send(repoChatScope(repoId), "Resume it");
    const actionId = (await idle()).messages[1]!.actions[0]!.id;
    const applied = chat.markApplied(repoChatScope(repoId), actionId);

    restart();
    expect(chat.get(repoChatScope(repoId)).messages).toEqual(applied.messages);
    expect(chat.get(repoChatScope(repoId)).messages[1]!.actions[0]!.appliedAt).not.toBeNull();

    chat.send(repoChatScope(repoId), "And now?");
    await idle();
    const call = adapter.calls[1]!.options;
    expect(call.resumeSessionId).toBe("fake-1");
    expect(call.prompt).not.toContain("## Earlier conversation");
  });

  it("deletes the stored conversation on /clear", async () => {
    chat.send(repoChatScope(repoId), "Hi");
    await idle();
    chat.send(repoChatScope(otherRepoId), "Other");
    await idle(otherRepoId);

    script = () => ({ hang: true });
    chat.send(repoChatScope(repoId), "Long question");
    chat.send(repoChatScope(repoId), "/clear");
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.chatMessages.list(repoId, null)).toEqual([]);
    expect(r.chatMessages.list(otherRepoId, null)).toHaveLength(2);

    restart();
    expect(chat.get(repoChatScope(repoId)).messages).toEqual([]);
    script = () => ({ structured: { reply: "Fresh", actions: [] } });
    chat.send(repoChatScope(repoId), "Again");
    await idle();
    expect(adapter.calls.at(-1)!.options.resumeSessionId).toBeUndefined();
    expect(adapter.calls.at(-1)!.options.prompt).not.toContain("## Earlier conversation");
  });

  it("replays the last messages when the session is for another CLI", async () => {
    restart({ historyLimit: 2 });
    script = (call) =>
      call === 1
        ? { fail: "CLI crashed" }
        : { structured: { reply: `Answer ${call}`, actions: [] } };
    chat.send(repoChatScope(repoId), "Question 0");
    await idle();
    chat.send(repoChatScope(repoId), "Question 1");
    await idle();
    chat.send(repoChatScope(repoId), "Question 2");
    await idle();

    r.repos.update(repoId, { defaultCli: "copilot" });
    restart({ historyLimit: 2 });
    chat.send(repoChatScope(repoId), "Question 3");
    await idle();
    const call = adapter.calls.at(-1)!.options;
    expect(call.resumeSessionId).toBeUndefined();
    const earlier = call.prompt.slice(
      call.prompt.indexOf("## Earlier conversation"),
      call.prompt.indexOf("## Message"),
    );
    expect(earlier).toContain("**User:** Question 2");
    expect(earlier).toContain("**Assistant:** Answer 2");
    expect(earlier).not.toContain("Question 1");
    expect(earlier).not.toContain("CLI crashed");
    expect(earlier).not.toContain("Question 3");
  });

  it("replays the conversation when a lost session is retried", async () => {
    chat.send(repoChatScope(repoId), "First");
    await idle();
    script = (call) =>
      call === 1 ? { missingSession: true } : { structured: { reply: "Back", actions: [] } };
    chat.send(repoChatScope(repoId), "Second");
    await idle();
    const [, resumed, retried] = adapter.calls.map((c) => c.options.prompt);
    expect(resumed).not.toContain("## Earlier conversation");
    expect(retried).toContain("**User:** First");
    expect(retried).toContain("**Assistant:** Hello");
    expect(retried).not.toContain("**User:** Second");
  });

  it("throws for an unknown repo", () => {
    expect(() => chat.get(repoChatScope("missing"))).toThrow(RepoNotFoundError);
    expect(() => chat.send(repoChatScope("missing"), "Hi")).toThrow(RepoNotFoundError);
  });
});

describe("exploration chats", () => {
  const scopeOf = (explorationId: string): ChatScope => ({ kind: "exploration", explorationId });

  function explore(repoIds: string[], title = DEFAULT_EXPLORATION_TITLE) {
    const row = r.explorations.insert({ title, repoIds });
    return { row, scope: scopeOf(row.id) };
  }

  async function idleScope(scope: ChatScope): Promise<ChatState> {
    for (let i = 0; i < 100 && chat.get(scope).busy; i++) await tick();
    return chat.get(scope);
  }

  it("runs in the home repo, reads the other scope repos and lists them in the prompt", async () => {
    const home = r.repos.create({ path: worktree, name: "web" });
    const lib = r.repos.create({ path: tmpdir(), name: "lib" });
    addTask("Fix login", lib.id);
    const { row, scope } = explore([home.id, lib.id]);
    const sent = chat.send(scope, "How do they talk?");
    expect(sent).toMatchObject({ explorationId: row.id, taskId: null, repoId: home.id });
    const state = await idleScope(scope);
    expect(state.messages.map((m) => m.role)).toEqual(["user", "assistant"]);

    const call = adapter.calls[0]!.options;
    expect(call.cwd).toBe(worktree);
    expect(call.permissions.profile).toBe("read-only");
    expect(call.permissions.readDirs).toEqual([tmpdir()]);
    expect(call.systemPrompt).toContain("exploration assistant");
    expect(call.prompt).toContain(`- \`${home.id}\` web · host none (home)`);
    expect(call.prompt).toContain("#### lib");
    expect(call.prompt).toContain("Fix login");
    // Nothing lands in a repo chat.
    expect(r.chatMessages.list(home.id, null)).toEqual([]);
  });

  it("skips a removed scope repo and refuses a turn with none left", async () => {
    const gone = r.repos.create({ path: "/code/gone", name: "gone" });
    const { scope } = explore([gone.id, repoId]);
    r.repos.delete(gone.id);
    chat.send(scope, "Still there?");
    await idleScope(scope);
    expect(adapter.calls[0]!.options.cwd).toBe("/code/app");

    const lone = r.repos.create({ path: "/code/lone", name: "lone" });
    const { scope: orphan } = explore([lone.id]);
    r.repos.delete(lone.id);
    expect(() => chat.send(orphan, "Hello?")).toThrow(RepoNotFoundError);
    expect(chat.get(orphan).messages).toEqual([]);
  });

  it("throws for an unknown exploration", () => {
    expect(() => chat.get(scopeOf("missing"))).toThrow(ExplorationNotFoundError);
    expect(() => chat.send(scopeOf("missing"), "Hi")).toThrow(ExplorationNotFoundError);
  });

  it("keeps only create-task, in a scope repo, with references from the scope", async () => {
    const { scope } = explore([repoId, otherRepoId]);
    const outside = r.repos.create({ path: "/code/outside", name: "outside" });
    script = () => ({
      structured: {
        reply: "Here",
        actions: [
          {
            kind: "create-task",
            title: "In other",
            description: "D",
            repoId: otherRepoId,
            referenceRepoIds: [repoId, outside.id, otherRepoId],
          },
          { kind: "create-task", title: "Elsewhere", description: "D", repoId: outside.id },
          { kind: "stop-task", taskId: "t1" },
        ],
      },
    });
    chat.send(scope, "Plan it");
    const state = await idleScope(scope);
    const actions = state.messages.at(-1)!.actions;
    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({
      kind: "create-task",
      repoId: otherRepoId,
      referenceRepoIds: [repoId],
    });
    expect(actions[1]).toMatchObject({ kind: "create-task", repoId });
    expect("referenceRepoIds" in actions[1]!).toBe(false);
  });

  it("strips the exploration fields from create-task in repo and task chats", async () => {
    script = () => ({
      structured: {
        reply: "Here",
        actions: [
          {
            kind: "create-task",
            title: "T",
            description: "D",
            repoId: otherRepoId,
            referenceRepoIds: [otherRepoId],
            fromAttachedIssue: true,
          },
        ],
      },
    });
    chat.send(repoChatScope(repoId), "Plan it");
    const state = await idle();
    const action = state.messages.at(-1)!.actions[0]!;
    expect(action).toMatchObject({ kind: "create-task", title: "T" });
    expect("repoId" in action).toBe(false);
    expect("referenceRepoIds" in action).toBe(false);
    expect("fromAttachedIssue" in action).toBe(false);
    expect("issue" in action).toBe(false);
  });

  it("names a default exploration from its first message and bumps updatedAt on every send", async () => {
    const { row, scope } = explore([repoId]);
    const before = r.explorations.get(row.id)!.updatedAt.getTime();
    await new Promise((resolve) => setTimeout(resolve, 5));
    chat.send(scope, "How does auth work?\nAnd sessions?");
    await idleScope(scope);
    const named = r.explorations.get(row.id)!;
    expect(named.title).toBe("How does auth work?");
    expect(named.updatedAt.getTime()).toBeGreaterThan(before);

    await new Promise((resolve) => setTimeout(resolve, 5));
    chat.send(scope, "Something else");
    await idleScope(scope);
    const again = r.explorations.get(row.id)!;
    expect(again.title).toBe("How does auth work?");
    expect(again.updatedAt.getTime()).toBeGreaterThan(named.updatedAt.getTime());

    const { row: titled, scope: titledScope } = explore([repoId], "Mine");
    chat.send(titledScope, "Hello");
    await idleScope(titledScope);
    expect(r.explorations.get(titled.id)!.title).toBe("Mine");
  });

  it("caps a title from a long first line", () => {
    const title = explorationTitleFrom("x".repeat(MAX_TITLE_CHARS + 10));
    expect(title).toHaveLength(MAX_TITLE_CHARS);
    expect(title.endsWith("…")).toBe(true);
  });

  it("reports busy from memory only", async () => {
    const { scope } = explore([repoId]);
    expect(chat.isBusy(scope)).toBe(false);
    script = () => ({ hang: true });
    chat.send(scope, "Long");
    expect(chat.isBusy(scope)).toBe(true);
    expect(chat.isBusy(repoChatScope(repoId))).toBe(false);
  });

  it("forgetExploration aborts the running turn and refuses new ones", async () => {
    const { row, scope } = explore([repoId]);
    script = () => ({ hang: true });
    chat.send(scope, "Long");
    await chat.forgetExploration(row.id);
    expect(adapter.calls[0]!.options.signal?.aborted).toBe(true);
    expect(chat.isBusy(scope)).toBe(false);
    expect(r.explorations.get(row.id)!.unread).toBe(false);
    expect(() => chat.send(scope, "Again")).toThrow(ExplorationNotFoundError);
  });

  it("marks unread after a reply and after a failed turn", async () => {
    const { row, scope } = explore([repoId]);
    const seen: boolean[] = [];
    const from = events.length;
    chat.send(scope, "Hi");
    await idleScope(scope);
    expect(r.explorations.get(row.id)!.unread).toBe(true);
    // The flag is set before the turn's final busy: false goes out.
    for (const e of events.slice(from)) {
      if (
        e.type === "chat.upserted" &&
        e.payload.chat.explorationId === row.id &&
        !e.payload.chat.busy
      ) {
        seen.push(r.explorations.get(row.id)!.unread);
      }
    }
    expect(seen.at(-1)).toBe(true);

    r.explorations.setUnread(row.id, false);
    script = () => ({ fail: "CLI crashed" });
    chat.send(scope, "Again");
    const state = await idleScope(scope);
    expect(state.messages.at(-1)!.role).toBe("error");
    expect(r.explorations.get(row.id)!.unread).toBe(true);
  });

  it("does not mark unread when /clear aborts the turn", async () => {
    const { row, scope } = explore([repoId]);
    script = () => ({ hang: true });
    chat.send(scope, "Long");
    chat.send(scope, "/clear");
    for (let i = 0; i < 5; i++) await tick();
    expect(r.explorations.get(row.id)!.unread).toBe(false);
    expect(r.explorationMessages.list(row.id)).toEqual([]);
  });

  describe("issues", () => {
    const issue = (key: string, title: string): ExploreStateIssue => ({
      key,
      title,
      labels: ["bug"],
      excerpt: `About ${title}`,
    });
    const attached: ExplorationIssue = {
      kind: "jira-issue",
      key: "ABC-7",
      connectionId: null,
      title: "Retry queue",
      url: "https://acme.atlassian.net/browse/ABC-7",
    };
    const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

    afterEach(() => {
      vi.useRealTimers();
    });

    it("lists each scope repo's issues and the attached issue's context", async () => {
      const scopeIssues = vi.fn((repo: Repo) =>
        Promise.resolve(
          repo.id === repoId ? [issue("#12", "Login fails")] : [issue("OT-1", "Other")],
        ),
      );
      const attachedIssueContext = vi.fn(() => Promise.resolve("# ABC-7\n\nFull details here"));
      chat = createService({ scopeIssues, attachedIssueContext });
      const { row, scope } = explore([repoId, otherRepoId]);
      r.explorations.update(row.id, { issue: attached });
      chat.send(scope, "Which issues?");
      const state = await idleScope(scope);
      expect(state.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(scopeIssues.mock.calls.map(([repo]) => repo.id)).toEqual([repoId, otherRepoId]);
      expect(attachedIssueContext).toHaveBeenCalledWith(attached, expect.any(AbortSignal));
      const prompt = adapter.calls[0]!.options.prompt;
      expect(prompt).toContain("### Issues");
      expect(prompt).toContain("app:\n\n- `#12` Login fails · labels bug · About Login fails");
      expect(prompt).toContain("other:\n\n- `OT-1` Other");
      expect(prompt).toContain(
        "### Attached issue\n\nBelongs to no repo in scope\n\n# ABC-7\n\nFull details here",
      );
    });

    it("names the scope repo the attached issue belongs to", async () => {
      r.repos.update(otherRepoId, { jiraProject: "ABC" });
      const { row, scope } = explore([repoId, otherRepoId]);
      r.explorations.update(row.id, { issue: attached });
      chat.send(scope, "Hi");
      await idleScope(scope);
      expect(adapter.calls[0]!.options.prompt).toContain(
        `### Attached issue\n\nBelongs to \`other\` (\`${otherRepoId}\`)`,
      );
    });

    describe("create-task from the attached issue", () => {
      const fromIssue = (repo?: string) => ({
        kind: "create-task",
        title: "Fix retries",
        description: "D",
        ...(repo ? { repoId: repo } : {}),
        fromAttachedIssue: true,
      });

      async function propose(
        action: Record<string, unknown>,
        withIssue = true,
      ): Promise<{ action: ChatAction; explorationId: string }> {
        r.repos.update(otherRepoId, { jiraProject: "ABC" });
        const { row, scope } = explore([repoId, otherRepoId]);
        if (withIssue) r.explorations.update(row.id, { issue: attached });
        script = () => ({ structured: { reply: "Here", actions: [action] } });
        chat.send(scope, "Make it a task");
        const state = await idleScope(scope);
        return { action: state.messages.at(-1)!.actions[0]!, explorationId: row.id };
      }

      it("freezes the issue into the stored action when the repo matches", async () => {
        const { action, explorationId } = await propose(fromIssue(otherRepoId));
        expect(action).toMatchObject({ kind: "create-task", repoId: otherRepoId, issue: attached });
        expect("fromAttachedIssue" in action).toBe(false);
        expect(r.explorationMessages.list(explorationId).at(-1)!.actions[0]).toMatchObject({
          issue: attached,
        });

        // Detaching the issue later leaves the stored copy alone.
        r.explorations.update(explorationId, { issue: null });
        expect(r.explorationMessages.list(explorationId).at(-1)!.actions[0]).toMatchObject({
          issue: attached,
        });
      });

      for (const [name, action, withIssue] of [
        ["no issue is attached", fromIssue(otherRepoId), false],
        ["the task falls back to a home repo the issue is not in", fromIssue(), true],
        ["the target repo is not the issue's", fromIssue(repoId), true],
        [
          "the flag is not set",
          { kind: "create-task", title: "T", description: "D", repoId: otherRepoId },
          true,
        ],
      ] as const) {
        it(`keeps a plain task when ${name}`, async () => {
          const { action: stored } = await propose(action, withIssue);
          expect(stored).toMatchObject({ kind: "create-task" });
          expect("issue" in stored).toBe(false);
          expect("fromAttachedIssue" in stored).toBe(false);
        });
      }
    });

    it("answers without issues when a port fails", async () => {
      chat = createService({
        scopeIssues: () => Promise.reject(new Error("no token")),
        attachedIssueContext: () => Promise.reject(new Error("gone")),
      });
      const { row, scope } = explore([repoId]);
      r.explorations.update(row.id, { issue: attached });
      chat.send(scope, "Hi");
      const state = await idleScope(scope);
      expect(state.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      const prompt = adapter.calls[0]!.options.prompt;
      expect(prompt).not.toContain("### Issues");
      expect(prompt).toContain("ABC-7 · Retry queue (details could not be read)");
    });

    it("answers without issues when a port never answers", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      chat = createService({ scopeIssues: () => never() });
      const { scope } = explore([repoId]);
      chat.send(scope, "Hi");
      await tick();
      expect(chat.get(scope).activity).toBe("Reading issues");
      expect(adapter.calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ISSUE_FETCH_TIMEOUT_MS);
      vi.useRealTimers();
      const state = await idleScope(scope);
      expect(state.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(adapter.calls[0]!.options.prompt).not.toContain("### Issues");
    });

    it("never reads issues for repo and task chats", async () => {
      const scopeIssues = vi.fn(() => Promise.resolve([issue("#1", "One")]));
      const attachedIssueContext = vi.fn(() => Promise.resolve("ctx"));
      chat = createService({ scopeIssues, attachedIssueContext });
      chat.send(repoChatScope(repoId), "Hi");
      await idle();
      const task = addTask("Fix login", repoId);
      chat.send(repoChatScope(repoId, task.id), "Hi");
      await idle(repoId, task.id);
      expect(scopeIssues).not.toHaveBeenCalled();
      expect(attachedIssueContext).not.toHaveBeenCalled();
      expect(adapter.calls[0]!.options.prompt).not.toContain("### Issues");
    });

    it("/clear while reading issues never starts the CLI, and the next message answers", async () => {
      const signals: AbortSignal[] = [];
      let hang = true;
      chat = createService({
        scopeIssues: (_repo, signal) => {
          signals.push(signal);
          return hang ? never() : Promise.resolve([issue("#3", "Fresh")]);
        },
      });
      const { row, scope } = explore([repoId]);
      chat.send(scope, "Long");
      await tick();
      chat.send(scope, "/clear");
      for (let i = 0; i < 5; i++) await tick();
      expect(signals[0]!.aborted).toBe(true);
      expect(adapter.calls).toHaveLength(0);
      expect(chat.get(scope)).toMatchObject({ busy: false, messages: [], activity: null });
      expect(r.explorationMessages.list(row.id)).toEqual([]);

      hang = false;
      chat.send(scope, "Again");
      const state = await idleScope(scope);
      expect(state.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(adapter.calls).toHaveLength(1);
      expect(adapter.calls[0]!.options.prompt).toContain("- `#3` Fresh");
    });

    it("forgetExploration while reading issues resolves at once without starting the CLI", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      chat = createService({ scopeIssues: () => never() });
      const { row, scope } = explore([repoId]);
      chat.send(scope, "Long");
      await Promise.resolve();
      await chat.forgetExploration(row.id);
      expect(vi.getTimerCount()).toBe(0);
      expect(adapter.calls).toHaveLength(0);
      expect(chat.isBusy(scope)).toBe(false);
    });
  });

  it("never marks an exploration unread from a repo or task chat", async () => {
    const { row } = explore([repoId]);
    const task = addTask("Fix login", repoId);
    chat.send(repoChatScope(repoId), "Hi");
    await idle();
    chat.send(repoChatScope(repoId, task.id), "Hi");
    await idle(repoId, task.id);
    expect(r.explorations.get(row.id)!.unread).toBe(false);
  });

  it("marks applied and adds actions on the exploration's messages", async () => {
    const { row, scope } = explore([repoId]);
    script = () => ({
      structured: {
        reply: "Here",
        actions: [{ kind: "create-task", title: "T", description: "D" }],
      },
    });
    chat.send(scope, "Plan it");
    const state = await idleScope(scope);
    const reply = state.messages.at(-1)!;
    chat.markApplied(scope, reply.actions[0]!.id);
    chat.addAction(scope, reply.id, { kind: "create-task", title: "More", description: "D" });
    const stored = r.explorationMessages.list(row.id).at(-1)!;
    expect(stored.actions[0]!.appliedAt).not.toBeNull();
    expect(stored.actions.map((a) => a.kind === "create-task" && a.title)).toEqual(["T", "More"]);
  });
});
