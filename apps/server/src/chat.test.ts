import {
  ChatActionNotFoundError,
  ChatBusyError,
  ChatMessageNotFoundError,
  ExplorationNotFoundError,
  RepoNotFoundError,
  TaskNotFoundError,
  repoChatScope,
  type ChatScope,
} from "@blackwall/core";
import { MAX_TITLE_CHARS, chatStateSchema, type ChatState } from "@blackwall/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { tokenCookieName } from "./auth.js";
import type { ChatRouteService } from "./chat.js";

const port = 4711;
const host = `127.0.0.1:${port}`;
let busy: boolean;
let chat: { [K in keyof ChatRouteService]: ReturnType<typeof vi.fn<ChatRouteService[K]>> };

function state(repoId: string, taskId?: string): ChatState {
  return {
    repoId,
    taskId: taskId ?? null,
    explorationId: null,
    busy,
    activity: null,
    draft: null,
    messages: [],
  };
}

/** The state of a scope the mock knows; throws like the service for anything else. */
function stateOf(scope: ChatScope): ChatState {
  if (scope.kind === "exploration") {
    if (scope.explorationId !== "e1") throw new ExplorationNotFoundError(scope.explorationId);
    return { ...state("r1"), explorationId: "e1" };
  }
  if (scope.repoId !== "r1") throw new RepoNotFoundError(scope.repoId);
  if (scope.kind === "task" && scope.taskId !== "t1") throw new TaskNotFoundError(scope.taskId);
  return state(scope.repoId, scope.kind === "task" ? scope.taskId : undefined);
}

beforeEach(() => {
  busy = false;
  chat = {
    get: vi.fn((scope: ChatScope) => stateOf(scope)),
    send: vi.fn((scope: ChatScope, text: string) => {
      const found = stateOf(scope);
      if (busy && text.trim() !== "/clear") throw new ChatBusyError();
      return found;
    }),
    markApplied: vi.fn((scope: ChatScope, actionId: string) => {
      const found = stateOf(scope);
      if (actionId !== "a1") throw new ChatActionNotFoundError(actionId);
      return found;
    }),
    addAction: vi.fn((scope: ChatScope, messageId: string) => {
      const found = stateOf(scope);
      if (messageId !== "m1") throw new ChatMessageNotFoundError(messageId);
      return found;
    }),
  };
});

function request(path: string, init: { method?: string; body?: unknown } = {}) {
  return requestAt(`repos/${path}`, init);
}

function requestAt(path: string, init: { method?: string; body?: unknown } = {}) {
  const app = createApp({ token: "test-token", getPort: () => port, chat }).app;
  return app.request(`http://${host}/api/${path}`, {
    method: init.method ?? "GET",
    headers: {
      host,
      cookie: `${tokenCookieName(port)}=test-token`,
      "content-type": "application/json",
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

describe("chat routes", () => {
  it("serves a repo's chat", async () => {
    const res = await request("r1/chat");
    expect(res.status).toBe(200);
    expect(chatStateSchema.parse(await res.json())).toEqual(state("r1"));
    expect(chat.get).toHaveBeenCalledWith(repoChatScope("r1"));
    expect((await request("nope/chat")).status).toBe(404);
  });

  it("serves a task's own chat at the task mount", async () => {
    const res = await request("r1/tasks/t1/chat");
    expect(res.status).toBe(200);
    expect(chatStateSchema.parse(await res.json())).toEqual(state("r1", "t1"));
    expect(chat.get).toHaveBeenCalledWith(repoChatScope("r1", "t1"));
    expect((await request("r1/tasks/nope/chat")).status).toBe(404);
  });

  it("accepts a message for the background answer", async () => {
    const res = await request("r1/chat", { method: "POST", body: { text: " Hi " } });
    expect(res.status).toBe(202);
    expect(chat.send).toHaveBeenCalledWith(repoChatScope("r1"), "Hi");
  });

  it("sends to the task's chat from the URL, and ignores a task id in the body", async () => {
    const res = await request("r1/tasks/t1/chat", { method: "POST", body: { text: "Why?" } });
    expect(res.status).toBe(202);
    expect(chat.send).toHaveBeenCalledWith(repoChatScope("r1", "t1"), "Why?");

    await request("r1/chat", { method: "POST", body: { text: "Hi", taskId: "t1" } });
    expect(chat.send).toHaveBeenLastCalledWith(repoChatScope("r1"), "Hi");
    expect(
      (await request("r1/tasks/nope/chat", { method: "POST", body: { text: "Hi" } })).status,
    ).toBe(404);
  });

  it("marks applied and adds actions in a task's chat", async () => {
    expect((await request("r1/tasks/t1/chat/actions/a1/applied", { method: "POST" })).status).toBe(
      200,
    );
    expect(chat.markApplied).toHaveBeenCalledWith(repoChatScope("r1", "t1"), "a1");
    const proposal = { kind: "create-task", title: "T", description: "D" };
    const res = await request("r1/tasks/t1/chat/messages/m1/actions", {
      method: "POST",
      body: proposal,
    });
    expect(res.status).toBe(200);
    expect(chat.addAction).toHaveBeenCalledWith(repoChatScope("r1", "t1"), "m1", proposal);
  });

  it("rejects empty text, unknown repos and messages while answering, but not /clear", async () => {
    expect((await request("r1/chat", { method: "POST", body: { text: "  " } })).status).toBe(400);
    expect((await request("r1/chat", { method: "POST", body: {} })).status).toBe(400);
    expect((await request("nope/chat", { method: "POST", body: { text: "Hi" } })).status).toBe(404);
    busy = true;
    expect((await request("r1/chat", { method: "POST", body: { text: "Hi" } })).status).toBe(409);
    expect((await request("r1/chat", { method: "POST", body: { text: "/clear" } })).status).toBe(
      202,
    );
  });

  it("marks an action applied", async () => {
    const res = await request("r1/chat/actions/a1/applied", { method: "POST" });
    expect(res.status).toBe(200);
    expect(chat.markApplied).toHaveBeenCalledWith(repoChatScope("r1"), "a1");
    expect((await request("r1/chat/actions/zz/applied", { method: "POST" })).status).toBe(404);
    expect((await request("nope/chat/actions/a1/applied", { method: "POST" })).status).toBe(404);
  });

  it("adds an action to a message", async () => {
    const path = "r1/chat/messages/m1/actions";
    const post = (to: string, body?: unknown) =>
      request(to, { method: "POST", ...(body !== undefined ? { body } : {}) });
    const res = await post(path, { kind: "create-task", title: " Fix it ", description: " Why " });
    expect(res.status).toBe(200);
    expect(chatStateSchema.parse(await res.json())).toEqual(state("r1"));
    expect(chat.addAction).toHaveBeenCalledWith(repoChatScope("r1"), "m1", {
      kind: "create-task",
      title: "Fix it",
      description: "Why",
    });

    const valid = { kind: "create-task", title: "T", description: "D" };
    expect((await post(path, { ...valid, title: "  " })).status).toBe(400);
    expect((await post(path, { ...valid, title: "x".repeat(MAX_TITLE_CHARS + 1) })).status).toBe(
      400,
    );
    expect((await post(path)).status).toBe(400);
    const env = {
      kind: "update-repo-env",
      repoId: "r1",
      cli: "claude",
      set: [{ name: "FOO", value: "bar" }],
    };
    const envRes = await post(path, env);
    expect(envRes.status).toBe(200);
    expect(chat.addAction).toHaveBeenLastCalledWith(repoChatScope("r1"), "m1", env);
    expect((await post(path, { ...valid, kind: "delete-repo" })).status).toBe(400);
    expect((await post("r1/chat/messages/zz/actions", valid)).status).toBe(404);
    expect((await post("nope/chat/messages/m1/actions", valid)).status).toBe(404);
  });

  it("serves an exploration's chat at its own mount", async () => {
    const scope = { kind: "exploration", explorationId: "e1" };
    const res = await requestAt("explorations/e1/chat");
    expect(res.status).toBe(200);
    expect(chatStateSchema.parse(await res.json()).explorationId).toBe("e1");
    expect(chat.get).toHaveBeenCalledWith(scope);

    const sent = await requestAt("explorations/e1/chat", { method: "POST", body: { text: "Hi" } });
    expect(sent.status).toBe(202);
    expect(chat.send).toHaveBeenCalledWith(scope, "Hi");

    await requestAt("explorations/e1/chat/actions/a1/applied", { method: "POST" });
    expect(chat.markApplied).toHaveBeenCalledWith(scope, "a1");
    expect((await requestAt("explorations/nope/chat")).status).toBe(404);
  });
});
