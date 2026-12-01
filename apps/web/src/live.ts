import {
  parseServerEvent,
  type ChatState,
  type Exploration,
  type ProjectRun,
  type ProjectRunOutput,
  type ClientEvent,
  type Finding,
  type QuotaState,
  type ServerEvent,
  type Step,
  type StepEvent,
  type StepUsage,
  type Task,
  type VoiceDownload,
  type VoiceState,
} from "@blackwall/shared";
import type { QueryClient } from "@tanstack/react-query";
import { appendProjectOutput } from "./project-run";
import { queryKeys } from "./query";

/** `connecting` before the first open; `reconnecting` after a drop until the next open. */
export type LiveStatus = "connecting" | "open" | "reconnecting";

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 10_000;

/** Backoff before reconnect attempt `attempt` (0-based): 0.5 s doubling to a 10 s cap. */
export function reconnectDelay(attempt: number): number {
  return Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
}

/** The part of `WebSocket` the live socket uses, so tests can pass a fake. */
export interface SocketLike {
  addEventListener(type: "open" | "close", listener: () => void): void;
  addEventListener(type: "message", listener: (message: { data: unknown }) => void): void;
  send(data: string): void;
  close(): void;
}

export interface LiveSocketOptions {
  url: string;
  onEvent: (event: ServerEvent) => void;
  onStatus?: (status: LiveStatus) => void;
  /** Called on every open after the first, when events may have been missed. */
  onReconnect?: () => void;
  createSocket?: (url: string) => SocketLike;
}

export interface LiveSocket {
  /** Sends when open; dropped otherwise. */
  send(event: ClientEvent): void;
  /** Closes for good; no further reconnects. */
  close(): void;
}

/**
 * Opens the typed event socket and keeps it open: after a drop it reconnects
 * with exponential backoff. Invalid server messages are dropped.
 */
export function openLiveSocket({
  url,
  onEvent,
  onStatus,
  onReconnect,
  createSocket = (target) => new WebSocket(target),
}: LiveSocketOptions): LiveSocket {
  let socket: SocketLike | null = null;
  let isOpen = false;
  let everOpened = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function connect() {
    const current = createSocket(url);
    socket = current;
    current.addEventListener("open", () => {
      if (socket !== current) return;
      isOpen = true;
      attempt = 0;
      onStatus?.("open");
      if (everOpened) onReconnect?.();
      everOpened = true;
    });
    current.addEventListener("message", (message) => {
      if (socket !== current) return;
      const event = typeof message.data === "string" ? parseServerEvent(message.data) : null;
      if (event) onEvent(event);
    });
    current.addEventListener("close", () => {
      if (socket !== current || closed) return;
      isOpen = false;
      socket = null;
      onStatus?.(everOpened ? "reconnecting" : "connecting");
      timer = setTimeout(connect, reconnectDelay(attempt++));
    });
  }

  onStatus?.("connecting");
  connect();

  return {
    send(event) {
      if (isOpen) socket?.send(JSON.stringify(event));
    },
    close() {
      closed = true;
      clearTimeout(timer);
      socket?.close();
      socket = null;
    },
  };
}

/** Hears every server event, after it is applied to the Query cache. */
export type LiveListener = (event: ServerEvent) => void;

/** An in-app feed of server events, for effects that react to events rather than data. */
export interface LiveEvents {
  emit(event: ServerEvent): void;
  /** Returns the unsubscribe. */
  subscribe(listener: LiveListener): () => void;
}

/**
 * A listener bus for live events. Each listener runs in its own try/catch, so
 * one that throws can't stop the others or the cache update before them.
 */
export function createLiveEvents(): LiveEvents {
  const listeners = new Set<LiveListener>();
  return {
    emit(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          console.error("Live event listener failed", error);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function upsertTask(tasks: Task[] | undefined, task: Task): Task[] | undefined {
  if (!tasks) return tasks;
  const index = tasks.findIndex((t) => t.id === task.id);
  return index === -1 ? [...tasks, task] : tasks.with(index, task);
}

const GIT_STATE_FIELDS = [
  "stage",
  "status",
  "gate",
  "worktreePath",
  "worktreeRemovedAt",
  "branch",
  "delivering",
] as const satisfies readonly (keyof Task)[];

/** The third part of the task query keys whose data comes from git. */
const GIT_QUERY_PARTS = new Set<unknown>(["diffs", "branch-diff", "worktree"]);

/** Whether an update can mean new commits; with no earlier copy, assume it does. */
function changesGitState(before: Task | undefined, task: Task): boolean {
  if (!before) return true;
  if (GIT_STATE_FIELDS.some((field) => before[field] !== task[field])) return true;
  return (
    before.deliveryTargets.length !== task.deliveryTargets.length ||
    before.deliveryTargets.some((target, i) => target !== task.deliveryTargets[i])
  );
}

/**
 * Drops a deleted task from the cache: from the inbox list and its own query
 * (an open task view leaves for the inbox). The backlog that may have
 * promoted it is refetched, since its item lost the link.
 */
export function forgetTask(client: QueryClient, taskId: string): void {
  const repoId = client.getQueryData<Task[]>(queryKeys.tasks)?.find((t) => t.id === taskId)?.repoId;
  client.setQueryData<Task[]>(queryKeys.tasks, (tasks) => tasks?.filter((t) => t.id !== taskId));
  client.removeQueries({ queryKey: queryKeys.task(taskId) });
  if (repoId) void client.invalidateQueries({ queryKey: queryKeys.backlog(repoId) });
}

/**
 * Writes an agent step's usage into its row of the loaded usage list. A step
 * with usage that has no row yet makes the list refetch once.
 */
function patchStepUsage(client: QueryClient, step: Step): void {
  if (step.agentId === null) return;
  const rows = client.getQueryData<StepUsage[]>(queryKeys.usage);
  if (!rows) return;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd } = step;
  if (rows.some((row) => row.stepId === step.id)) {
    client.setQueryData<StepUsage[]>(queryKeys.usage, (list) =>
      list?.map((row) =>
        row.stepId === step.id
          ? { ...row, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd }
          : row,
      ),
    );
    return;
  }
  const used =
    inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens > 0 || costUsd !== null;
  if (used) void client.invalidateQueries({ queryKey: queryKeys.usage });
}

/**
 * An exploration's `chat.upserted`: writes its conversation and patches `busy`
 * on its row in the list. When a turn ends (busy to idle) the list refetches,
 * so the row carries the server's `unread` and new title.
 */
function applyExplorationChat(client: QueryClient, explorationId: string, chat: ChatState): void {
  client.setQueryData<ChatState>(queryKeys.explorationChat(explorationId), chat);
  const before = client
    .getQueryData<Exploration[]>(queryKeys.explorations)
    ?.find((e) => e.id === explorationId);
  if (before === undefined || before.busy === chat.busy) return;
  client.setQueryData<Exploration[]>(queryKeys.explorations, (list) =>
    list?.map((e) => (e.id === explorationId ? { ...e, busy: chat.busy } : e)),
  );
  if (before.busy && !chat.busy) {
    void client.invalidateQueries({ queryKey: queryKeys.explorations });
  }
}

/**
 * Applies a server event to the Query cache: task changes are written in
 * place, and refetch a task's git data only when a field that can move it
 * changed; everything else invalidates the queries that hold it, so open views
 * refetch. Step output is appended to an already loaded log, and a step's
 * running usage (`step.usage`) is patched into the loaded steps and usage
 * list without refetching anything.
 */
export function applyServerEvent(client: QueryClient, event: ServerEvent): void {
  switch (event.type) {
    case "task.upserted": {
      const { task } = event.payload;
      const before =
        client.getQueryData<Task>(queryKeys.task(task.id)) ??
        client.getQueryData<Task[]>(queryKeys.tasks)?.find((t) => t.id === task.id);
      client.setQueryData<Task[]>(queryKeys.tasks, (tasks) => upsertTask(tasks, task));
      client.setQueryData<Task>(queryKeys.task(task.id), task);
      // A stage, status, gate, workspace or delivery change can mean new
      // commits. The delivery plan depends on too many fields to gate.
      if (changesGitState(before, task)) {
        void client.invalidateQueries({ queryKey: queryKeys.taskDiffs(task.id) });
        void client.invalidateQueries({ queryKey: queryKeys.taskBranchDiff(task.id) });
        void client.invalidateQueries({ queryKey: queryKeys.taskArtifacts(task.id) });
        void client.invalidateQueries({ queryKey: queryKeys.taskWorktree(task.id) });
      }
      void client.invalidateQueries({ queryKey: queryKeys.taskDelivery(task.id) });
      // A finished task can unblock the backlog items that depend on it, and
      // its delivery run's finish time is when it was resolved.
      if (task.status === "done") {
        void client.invalidateQueries({ queryKey: queryKeys.backlog(task.repoId) });
        void client.invalidateQueries({ queryKey: queryKeys.doneTimes });
      }
      break;
    }
    case "task.removed":
      forgetTask(client, event.payload.taskId);
      void client.invalidateQueries({ queryKey: queryKeys.activeAgents });
      void client.invalidateQueries({ queryKey: queryKeys.doneTimes });
      void client.invalidateQueries({ queryKey: queryKeys.usage });
      break;
    case "run.upserted":
      void client.invalidateQueries({ queryKey: queryKeys.taskRuns(event.payload.run.taskId) });
      break;
    case "step.upserted": {
      const { step } = event.payload;
      void client.invalidateQueries({ queryKey: queryKeys.runSteps(step.runId) });
      void client.invalidateQueries({ queryKey: queryKeys.activeAgents });
      // A step can write artifacts, and the step carries no task id.
      void client.invalidateQueries({
        predicate: (query) => query.queryKey[0] === "tasks" && query.queryKey[2] === "artifacts",
      });
      // The harness commits the round at the start of Checks, after the stage
      // change and before its first harness step is published.
      if (step.agentId === null && step.stage === "checks") {
        void client.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === "tasks" && GIT_QUERY_PARTS.has(query.queryKey[2]),
        });
      }
      patchStepUsage(client, step);
      break;
    }
    case "step.usage": {
      const { step } = event.payload;
      client.setQueryData<Step[]>(queryKeys.runSteps(step.runId), (steps) =>
        steps?.map((s) => (s.id === step.id ? step : s)),
      );
      patchStepUsage(client, step);
      break;
    }
    case "step.event": {
      const { event: entry } = event.payload;
      client.setQueryData<StepEvent[]>(queryKeys.stepEvents(entry.stepId), (log) =>
        log ? [...log, entry] : log,
      );
      // A sub-agent starting or returning adds or removes its grid dot.
      if (entry.type === "subagent-start" || entry.type === "subagent-end") {
        void client.invalidateQueries({ queryKey: queryKeys.activeAgents });
      }
      break;
    }
    case "finding.upserted": {
      const { taskId } = event.payload.finding;
      void client.invalidateQueries({ queryKey: queryKeys.taskFindings(taskId) });
      // At review triage a new or overridden finding changes what can be posted.
      void client.invalidateQueries({ queryKey: queryKeys.taskDelivery(taskId) });
      break;
    }
    case "finding.deleted": {
      const { taskId, findingIds } = event.payload;
      const deleted = new Set(findingIds);
      client.setQueryData<Finding[]>(queryKeys.taskFindings(taskId), (list) =>
        list?.filter((f) => !deleted.has(f.id)),
      );
      void client.invalidateQueries({ queryKey: queryKeys.taskFindings(taskId) });
      void client.invalidateQueries({ queryKey: queryKeys.taskDelivery(taskId) });
      break;
    }
    case "grill.upserted":
      void client.invalidateQueries({
        queryKey: queryKeys.taskGrill(event.payload.question.taskId),
      });
      break;
    case "backlog.changed":
      // The prefix covers the repo's runner state too.
      void client.invalidateQueries({ queryKey: queryKeys.backlog(event.payload.repoId) });
      break;
    case "memories.changed":
      // The prefix covers the repo's backfill status too; refetching it keeps its counts fresh.
      void client.invalidateQueries({ queryKey: queryKeys.memories(event.payload.repoId) });
      break;
    case "quota.changed":
      client.setQueryData<QuotaState[]>(queryKeys.quota, event.payload.quota);
      break;
    case "chat.upserted": {
      const { chat } = event.payload;
      if (chat.explorationId !== null) {
        applyExplorationChat(client, chat.explorationId, chat);
        break;
      }
      client.setQueryData<ChatState>(queryKeys.chat(chat.repoId, chat.taskId), chat);
      break;
    }
    case "voice.upserted": {
      const { voice } = event.payload;
      const before = client.getQueryData<VoiceState>(queryKeys.voice)?.created;
      client.setQueryData<VoiceState>(queryKeys.voice, voice);
      // A voice submit added a backlog item, and maybe started its task.
      const { created } = voice;
      if (created && (before?.itemId !== created.itemId || before.taskId !== created.taskId)) {
        void client.invalidateQueries({ queryKey: queryKeys.backlog(created.repoId) });
        void client.invalidateQueries({ queryKey: queryKeys.tasks });
      }
      break;
    }
    case "voice.download": {
      const { download } = event.payload;
      client.setQueryData<VoiceDownload>(queryKeys.voiceDownload, download);
      // The model is in place: the mic and Settings recheck whether voice is ready.
      if (download.phase === "done") {
        void client.invalidateQueries({ queryKey: queryKeys.voiceStatus });
      }
      break;
    }
    case "projectRun.upserted": {
      const { run } = event.payload;
      client.setQueryData<ProjectRun[]>(queryKeys.projectRuns, (runs) =>
        runs ? [...runs.filter((r) => r.repoId !== run.repoId), run] : runs,
      );
      const key = queryKeys.projectRunOutput(run.repoId);
      const output = client.getQueryData<ProjectRunOutput | null>(key);
      // A new run: the cached output belongs to the previous one.
      if (output !== undefined && output?.runId !== run.runId) {
        void client.invalidateQueries({ queryKey: key });
      }
      break;
    }
    case "projectRun.output": {
      const { repoId } = event.payload;
      const key = queryKeys.projectRunOutput(repoId);
      const cached = client.getQueryData<ProjectRunOutput | null>(key);
      // Nothing cached: the output window is closed and fetches it when opened.
      if (cached === undefined) break;
      const next = appendProjectOutput(cached, event.payload);
      if (next) client.setQueryData(key, next);
      else void client.invalidateQueries({ queryKey: key });
      break;
    }
    case "data.imported":
      // Every row was replaced: drop all cached data and refetch what is on screen.
      void client.resetQueries();
      break;
    case "pong":
    case "error":
      break;
  }
}
