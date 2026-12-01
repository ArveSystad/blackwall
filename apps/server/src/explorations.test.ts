import {
  createExplorationService,
  createRepositories,
  type ChatScope,
  type OpenedDatabase,
  type Repositories,
} from "@blackwall/core";
import { openTestDatabase } from "@blackwall/core/testing";
import { DEFAULT_EXPLORATION_TITLE, explorationSchema, type ChatState } from "@blackwall/shared";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorResponse } from "./errors.js";
import { explorationRoutes } from "./explorations.js";

let opened: OpenedDatabase;
let repositories: Repositories;
let app: Hono;
let repoId: string;
let otherRepoId: string;
let chat: {
  isBusy: ReturnType<typeof vi.fn<(scope: ChatScope) => boolean>>;
  send: ReturnType<typeof vi.fn<(scope: ChatScope, text: string) => ChatState>>;
  forgetExploration: ReturnType<typeof vi.fn<(id: string) => Promise<void>>>;
};

beforeEach(() => {
  opened = openTestDatabase(":memory:");
  repositories = createRepositories(opened.db);
  repoId = repositories.repos.create({ path: "/code/app", name: "app" }).id;
  otherRepoId = repositories.repos.create({ path: "/code/other", name: "other" }).id;
  chat = {
    isBusy: vi.fn(() => false),
    send: vi.fn((scope: ChatScope): ChatState => ({
      repoId,
      taskId: null,
      explorationId: scope.kind === "exploration" ? scope.explorationId : null,
      busy: true,
      activity: null,
      draft: null,
      messages: [],
    })),
    forgetExploration: vi.fn(async () => undefined),
  };
  const service = createExplorationService({
    explorations: repositories.explorations,
    repos: repositories.repos,
    chat,
  });
  app = new Hono().onError(errorResponse).route("/api/explorations", explorationRoutes(service));
});

afterEach(() => opened.close());

function request(path: string, init: { method?: string; body?: unknown } = {}) {
  return app.request(`http://localhost/api/explorations${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

describe("exploration routes", () => {
  it("creates one and sends its first message", async () => {
    const res = await request("", {
      method: "POST",
      body: { repoIds: [repoId, otherRepoId, repoId], message: " How? " },
    });
    expect(res.status).toBe(201);
    const created = explorationSchema.parse(await res.json());
    expect(created).toMatchObject({
      title: DEFAULT_EXPLORATION_TITLE,
      repoIds: [repoId, otherRepoId],
      busy: false,
      unread: false,
    });
    expect(chat.send).toHaveBeenCalledWith(
      { kind: "exploration", explorationId: created.id },
      "How?",
    );

    const list = await request("");
    expect((await list.json()).map((e: { id: string }) => e.id)).toEqual([created.id]);
  });

  it("refuses an unknown repo without storing anything, and an empty scope", async () => {
    const unknown = await request("", {
      method: "POST",
      body: { repoIds: ["nope"], message: "Hi" },
    });
    expect(unknown.status).toBe(404);
    expect(repositories.explorations.list()).toEqual([]);
    expect(chat.send).not.toHaveBeenCalled();
    expect((await request("", { method: "POST", body: { repoIds: [] } })).status).toBe(400);
  });

  it("removes the exploration when the first send fails", async () => {
    chat.send.mockImplementation(() => {
      throw new Error("boom");
    });
    const res = await request("", { method: "POST", body: { repoIds: [repoId], message: "Hi" } });
    expect(res.status).toBe(500);
    expect(repositories.explorations.list()).toEqual([]);
  });

  it("renames and rescopes, refusing an empty title or scope", async () => {
    const e = repositories.explorations.insert({ title: "A", repoIds: [repoId] });
    const res = await request(`/${e.id}`, {
      method: "PATCH",
      body: { title: " Auth ", repoIds: [otherRepoId, repoId] },
    });
    expect(res.status).toBe(200);
    expect(explorationSchema.parse(await res.json())).toMatchObject({
      title: "Auth",
      repoIds: [otherRepoId, repoId],
    });
    expect((await request(`/${e.id}`, { method: "PATCH", body: { title: "  " } })).status).toBe(
      400,
    );
    expect((await request(`/${e.id}`, { method: "PATCH", body: { repoIds: [] } })).status).toBe(
      400,
    );
    expect((await request("/nope", { method: "PATCH", body: { title: "X" } })).status).toBe(404);
  });

  it("attaches and detaches an issue, refusing an invalid one", async () => {
    const e = repositories.explorations.insert({ title: "A", repoIds: [repoId] });
    const issue = {
      kind: "github-issue",
      url: "https://github.com/acme/app/issues/12",
      owner: "acme",
      repo: "app",
      number: 12,
      connectionId: null,
      title: "Login fails",
    };
    const attached = await request(`/${e.id}`, { method: "PATCH", body: { issue } });
    expect(attached.status).toBe(200);
    expect(explorationSchema.parse(await attached.json()).issue).toEqual(issue);
    expect(repositories.explorations.get(e.id)!.issue).toEqual(issue);

    const renamed = await request(`/${e.id}`, { method: "PATCH", body: { title: "B" } });
    expect(explorationSchema.parse(await renamed.json()).issue).toEqual(issue);

    const detached = await request(`/${e.id}`, { method: "PATCH", body: { issue: null } });
    expect(detached.status).toBe(200);
    expect(explorationSchema.parse(await detached.json()).issue).toBeNull();
    expect(repositories.explorations.get(e.id)!.issue).toBeNull();

    const bad = await request(`/${e.id}`, {
      method: "PATCH",
      body: { issue: { ...issue, kind: "github-pr" } },
    });
    expect(bad.status).toBe(400);
  });

  it("marks read without changing updatedAt, and 404s an unknown id", async () => {
    const at = new Date("2026-10-14T10:00:00.000Z");
    const e = repositories.explorations.insert({ title: "A", repoIds: [repoId], updatedAt: at });
    repositories.explorations.setUnread(e.id, true);
    const res = await request(`/${e.id}/read`, { method: "POST" });
    expect(res.status).toBe(204);
    expect(repositories.explorations.get(e.id)).toMatchObject({ unread: false, updatedAt: at });
    expect((await request("/nope/read", { method: "POST" })).status).toBe(404);
  });

  it("deletes after ending its chat, and 404s an unknown id", async () => {
    const e = repositories.explorations.insert({ title: "A", repoIds: [repoId] });
    expect((await request(`/${e.id}`, { method: "DELETE" })).status).toBe(204);
    expect(chat.forgetExploration).toHaveBeenCalledWith(e.id);
    expect(repositories.explorations.get(e.id)).toBeUndefined();
    expect((await request("/nope", { method: "DELETE" })).status).toBe(404);
  });
});
