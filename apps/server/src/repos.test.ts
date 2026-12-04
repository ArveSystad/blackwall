import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createConnectionService,
  createConnectionTokens,
  createMemorySecretStore,
  createRepoRenameLocks,
  createRepoService,
  createRepositories,
  type OpenedDatabase,
} from "@blackwall/core";
import { copySeedRepo, copySeedRepoWithOrigin, openTestDatabase } from "@blackwall/core/testing";
import {
  STALE_REPO_STATUS,
  cliCheckResultSchema,
  repoRelocateResultSchema,
  repoRenameResultSchema,
  repoScanResultSchema,
  repoSchema,
  repoSyncSchema,
  repoTreeSchema,
  repoViewSchema,
  staleRepoSchema,
  type CliCheckInput,
  type ServerEvent,
} from "@blackwall/shared";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { tokenCookieName } from "./auth.js";
import { errorResponse } from "./errors.js";
import { repoRoutes } from "./repos.js";

const launchToken = "test-token";
const port = 4711;
const host = `127.0.0.1:${port}`;
const cookie = `${tokenCookieName(port)}=${launchToken}`;

let opened: OpenedDatabase;
let root: string;
let app: ReturnType<typeof createApp>["app"];
/** Repos whose Run project run the routes stopped. */
let stopped: string[];
/** What the stub CLI check was called with. */
let checks: { input: CliCheckInput; cwd: string }[];

beforeEach(() => {
  opened = openTestDatabase(":memory:");
  const repositories = createRepositories(opened.db);
  const tokens = createConnectionTokens({
    store: createMemorySecretStore(),
    connections: repositories.connections,
    env: {},
  });
  const connections = createConnectionService({ connections: repositories.connections, tokens });
  const repos = createRepoService({ repos: repositories.repos, connections });
  stopped = [];
  checks = [];
  app = createApp({
    token: launchToken,
    getPort: () => port,
    repos,
    projectRuns: {
      list: () => [],
      start: () => {
        throw new Error("not used");
      },
      stop: async (id) => void stopped.push(id),
      output: () => null,
    },
    checkCli: async (input, cwd) => {
      checks.push({ input, cwd });
      return {
        cli: input.cli,
        env: [],
        steps: [
          {
            label: "Version",
            command: `${input.cli} --version`,
            ok: true,
            exitCode: 0,
            output: "1.0.0",
            durationMs: 5,
          },
        ],
      };
    },
  }).app;
  root = realpathSync(mkdtempSync(join(tmpdir(), "blackwall-repo-routes-")));
});

afterEach(() => {
  opened.close();
  rmSync(root, { recursive: true, force: true });
});

function request(path: string, init: { method?: string; body?: unknown } = {}) {
  return app.request(`http://${host}${path}`, {
    method: init.method ?? "GET",
    headers: { host, cookie, "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

function gitRepo(name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["init", "--quiet"], { cwd: path, stdio: "ignore" });
  return path;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function commit(dir: string, file: string): string {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", `edit ${file}`);
  return git(dir, "rev-parse", "HEAD");
}

/** The initial commit {@link commit} would make of `README.md`. */
const seedReadme = { files: { "README.md": "README.md\n" }, message: "edit README.md" };

/** A git repo with a bare `origin` and one pushed commit on main. */
function clonedRepo(name: string): { path: string; origin: string } {
  const origin = join(root, `${name}-origin.git`);
  const path = join(root, name);
  copySeedRepoWithOrigin(path, origin, seedReadme);
  return { path, origin };
}

describe("repo routes", () => {
  it("scans a folder and registers each git repo", async () => {
    const paths = [gitRepo("a"), gitRepo("b"), gitRepo("c")];
    const scan = await request("/api/repos/scan", { method: "POST", body: { root } });
    expect(scan.status).toBe(200);
    const result = repoScanResultSchema.parse(await scan.json());
    expect(result.added.map((r) => r.path)).toEqual(paths);

    const list = repoViewSchema.array().parse(await (await request("/api/repos")).json());
    expect(list).toHaveLength(3);
    expect(list.every((r) => r.exists)).toBe(true);
  });

  it("adds, edits and deletes a repo", async () => {
    const add = await request("/api/repos", {
      method: "POST",
      body: { path: gitRepo("app"), checkCommands: ["make test"] },
    });
    expect(add.status).toBe(201);
    const repo = repoSchema.parse(await add.json());
    expect(repo.defaultCli).toBe("claude");
    expect(repo.defaultOrigin).toBe("jira-issue");
    expect(repo.maxBacklogTasks).toBeNull();

    const patch = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: {
        checkCommands: [],
        setupCommands: ["pnpm install --frozen-lockfile"],
        runCommands: ["pnpm dev"],
        defaultCli: "copilot",
        defaultOrigin: "free-text",
        maxBacklogTasks: 2,
      },
    });
    expect(repoSchema.parse(await patch.json())).toMatchObject({
      checkCommands: [],
      setupCommands: ["pnpm install --frozen-lockfile"],
      runCommands: ["pnpm dev"],
      defaultCli: "copilot",
      defaultOrigin: "free-text",
      maxBacklogTasks: 2,
    });
    const invalid = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { maxBacklogTasks: 0 },
    });
    expect(invalid.status).toBe(400);

    expect(repo.defaultBranch).toBe("main");
    const branch = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { defaultBranch: "develop" },
    });
    expect(repoSchema.parse(await branch.json()).defaultBranch).toBe("develop");
    const badBranch = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { defaultBranch: "-develop" },
    });
    expect(badBranch.status).toBe(400);

    expect(stopped).toEqual([]);
    expect((await request(`/api/repos/${repo.id}`, { method: "DELETE" })).status).toBe(204);
    expect(stopped).toEqual([repo.id]);
    expect((await request(`/api/repos/${repo.id}`)).status).toBe(404);
  });

  it("saves and returns the repo's CLI environment, refusing bad names", async () => {
    const add = await request("/api/repos", { method: "POST", body: { path: gitRepo("app") } });
    const repo = repoSchema.parse(await add.json());
    expect(repo.cliEnv).toEqual({});
    const cliEnv = { claude: { CLAUDE_CONFIG_DIR: "/second" } };
    const patch = await request(`/api/repos/${repo.id}`, { method: "PATCH", body: { cliEnv } });
    expect(repoSchema.parse(await patch.json()).cliEnv).toEqual(cliEnv);
    const get = await request(`/api/repos/${repo.id}`);
    expect(repoSchema.parse(await get.json()).cliEnv).toEqual(cliEnv);
    const bad = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { cliEnv: { claude: { "A-B": "x" } } },
    });
    expect(bad.status).toBe(400);
  });

  it("merges a CLI's variable changes and refuses invalid ones", async () => {
    const add = await request("/api/repos", { method: "POST", body: { path: gitRepo("app") } });
    const repo = repoSchema.parse(await add.json());
    await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { cliEnv: { claude: { KEEP: "1", OLD: "x" }, copilot: { C: "2" } } },
    });

    const patch = await request(`/api/repos/${repo.id}/cli-env`, {
      method: "POST",
      body: {
        cli: "claude",
        set: [
          { name: "NEW", value: "3" },
          { name: "OLD", value: "y" },
        ],
        unset: ["KEEP"],
      },
    });
    expect(patch.status).toBe(200);
    expect(repoSchema.parse(await patch.json()).cliEnv).toEqual({
      claude: { OLD: "y", NEW: "3" },
      copilot: { C: "2" },
    });
    const get = await request(`/api/repos/${repo.id}`);
    expect(repoSchema.parse(await get.json()).cliEnv).toEqual({
      claude: { OLD: "y", NEW: "3" },
      copilot: { C: "2" },
    });

    const empty = await request(`/api/repos/${repo.id}/cli-env`, {
      method: "POST",
      body: { cli: "claude" },
    });
    expect(empty.status).toBe(400);
    const badName = await request(`/api/repos/${repo.id}/cli-env`, {
      method: "POST",
      body: { cli: "claude", set: [{ name: "1X", value: "x" }] },
    });
    expect(badName.status).toBe(400);
    const duplicate = await request(`/api/repos/${repo.id}/cli-env`, {
      method: "POST",
      body: {
        cli: "claude",
        set: [
          { name: "A", value: "1" },
          { name: "A", value: "2" },
        ],
      },
    });
    expect(duplicate.status).toBe(400);
    const unknown = await request("/api/repos/nope/cli-env", {
      method: "POST",
      body: { cli: "claude", set: [{ name: "A", value: "1" }] },
    });
    expect(unknown.status).toBe(404);
    expect(repoSchema.parse(await (await request(`/api/repos/${repo.id}`)).json()).cliEnv).toEqual({
      claude: { OLD: "y", NEW: "3" },
      copilot: { C: "2" },
    });
  });

  it("checks a CLI with the body's environment in the repo's folder", async () => {
    const path = gitRepo("app");
    const add = await request("/api/repos", { method: "POST", body: { path } });
    const repo = repoSchema.parse(await add.json());
    const res = await request(`/api/repos/${repo.id}/cli-check`, {
      method: "POST",
      body: { cli: "claude", env: { CLAUDE_CONFIG_DIR: "/second" } },
    });
    expect(res.status).toBe(200);
    expect(cliCheckResultSchema.parse(await res.json()).steps[0]?.output).toBe("1.0.0");
    expect(checks).toEqual([
      {
        input: { cli: "claude", env: { CLAUDE_CONFIG_DIR: "/second" }, prompt: false },
        cwd: repo.path,
      },
    ]);

    const bad = await request(`/api/repos/${repo.id}/cli-check`, {
      method: "POST",
      body: { cli: "codex", env: {} },
    });
    expect(bad.status).toBe(400);
    const unknown = await request("/api/repos/nope/cli-check", {
      method: "POST",
      body: { cli: "claude", env: {} },
    });
    expect(unknown.status).toBe(404);
    expect(checks).toHaveLength(1);
  });

  it("accepts and returns the agent trust level and the project MCP and hook flags", async () => {
    const add = await request("/api/repos", { method: "POST", body: { path: gitRepo("app") } });
    const repo = repoSchema.parse(await add.json());
    expect(repo).toMatchObject({
      agentTrust: "locked",
      trustProjectMcp: false,
      trustProjectHooks: false,
    });

    const patch = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { agentTrust: "trusted", trustProjectMcp: true, trustProjectHooks: true },
    });
    expect(patch.status).toBe(200);
    expect(repoSchema.parse(await patch.json())).toMatchObject({
      agentTrust: "trusted",
      trustProjectMcp: true,
      trustProjectHooks: true,
    });
    expect(repoSchema.parse(await (await request(`/api/repos/${repo.id}`)).json())).toMatchObject({
      agentTrust: "trusted",
      trustProjectMcp: true,
      trustProjectHooks: true,
    });

    const invalid = await request(`/api/repos/${repo.id}`, {
      method: "PATCH",
      body: { agentTrust: "wide-open" },
    });
    expect(invalid.status).toBe(400);
  });

  it("reorders repos and lists favourites first", async () => {
    gitRepo("a");
    gitRepo("b");
    gitRepo("c");
    await request("/api/repos/scan", { method: "POST", body: { root } });
    const listed = async () =>
      repoViewSchema
        .array()
        .parse(await (await request("/api/repos")).json())
        .map((r) => r.name);
    const [a, b, c] = repoViewSchema.array().parse(await (await request("/api/repos")).json());

    const res = await request("/api/repos/reorder", {
      method: "POST",
      body: { ids: [c!.id, a!.id, b!.id] },
    });
    expect(res.status).toBe(200);
    expect(
      repoViewSchema
        .array()
        .parse(await res.json())
        .map((r) => r.name),
    ).toEqual(["c", "a", "b"]);
    expect(await listed()).toEqual(["c", "a", "b"]);

    const partial = await request("/api/repos/reorder", {
      method: "POST",
      body: { ids: [a!.id, b!.id] },
    });
    expect(partial.status).toBe(400);
    expect(await partial.json()).toEqual({ error: "List every repo exactly once" });
    expect(
      (await request("/api/repos/reorder", { method: "POST", body: { ids: "a" } })).status,
    ).toBe(400);

    const patch = await request(`/api/repos/${b!.id}`, {
      method: "PATCH",
      body: { favorite: true },
    });
    expect(repoSchema.parse(await patch.json()).favorite).toBe(true);
    expect(await listed()).toEqual(["b", "c", "a"]);
  });

  it("registers suggested run commands and serves them for reset", async () => {
    const path = gitRepo("app");
    writeFileSync(join(path, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    const add = await request("/api/repos", { method: "POST", body: { path } });
    const repo = repoSchema.parse(await add.json());
    expect(repo.runCommands).toEqual(["npm run dev"]);

    const res = await request(`/api/repos/${repo.id}/suggested-run`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(["npm run dev"]);
  });

  it("rejects bad input", async () => {
    expect((await request("/api/repos", { method: "POST", body: {} })).status).toBe(400);
    const plain = join(root, "plain");
    mkdirSync(plain);
    const res = await request("/api/repos", { method: "POST", body: { path: plain } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: `${plain} is not the root of a git repo` });
  });

  it("warns about a deleted repo folder when the repo is used and removes it", async () => {
    const path = gitRepo("app");
    const add = await request("/api/repos", { method: "POST", body: { path } });
    const repo = repoSchema.parse(await add.json());
    rmSync(path, { recursive: true, force: true });

    const res = await request(`/api/repos/${repo.id}/refresh`, { method: "POST" });
    expect(res.status).toBe(STALE_REPO_STATUS);
    const stale = staleRepoSchema.parse(await res.json());
    expect(stale).toMatchObject({ repoId: repo.id, path, removed: true });
    expect(stale.message).toContain("no longer exists");
    expect(await (await request("/api/repos")).json()).toEqual([]);
  });

  it("reads main's sync status", async () => {
    const plain = repoSchema.parse(
      await (
        await request("/api/repos", { method: "POST", body: { path: gitRepo("plain") } })
      ).json(),
    );
    const none = await request(`/api/repos/${plain.id}/sync`);
    expect(none.status).toBe(200);
    expect(await none.json()).toBeNull();

    const { path } = clonedRepo("app");
    const repo = repoSchema.parse(
      await (await request("/api/repos", { method: "POST", body: { path } })).json(),
    );
    commit(path, "a.txt");
    const res = await request(`/api/repos/${repo.id}/sync`);
    expect(repoSyncSchema.parse(await res.json())).toEqual({ branch: "main", ahead: 1, behind: 0 });
  });

  it("pushes main, refusing when there is nothing to push", async () => {
    const { path, origin } = clonedRepo("app");
    const repo = repoSchema.parse(
      await (await request("/api/repos", { method: "POST", body: { path } })).json(),
    );
    const nothing = await request(`/api/repos/${repo.id}/push`, { method: "POST" });
    expect(nothing.status).toBe(400);
    expect(await nothing.json()).toEqual({ error: "Nothing to push" });

    const sha = commit(path, "a.txt");
    const res = await request(`/api/repos/${repo.id}/push`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(repoSyncSchema.parse(await res.json())).toEqual({ branch: "main", ahead: 0, behind: 0 });
    expect(git(origin, "rev-parse", "refs/heads/main")).toBe(sha);
  });

  it("answers 502 when git rejects the push", async () => {
    const { path, origin } = clonedRepo("app");
    const repo = repoSchema.parse(
      await (await request("/api/repos", { method: "POST", body: { path } })).json(),
    );
    writeFileSync(join(origin, "hooks", "pre-receive"), "#!/bin/sh\necho rejected >&2\nexit 1\n", {
      mode: 0o755,
    });
    commit(path, "a.txt");
    const res = await request(`/api/repos/${repo.id}/push`, { method: "POST" });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("rejected");
  });
});

describe("repo rename route", () => {
  let renameApp: Hono;
  let repositories: ReturnType<typeof createRepositories>;
  let events: ServerEvent[];
  let renamed: string[];

  beforeEach(() => {
    events = [];
    renamed = [];
    repositories = createRepositories(opened.db);
    const tokens = createConnectionTokens({
      store: createMemorySecretStore(),
      connections: repositories.connections,
      env: {},
    });
    const connections = createConnectionService({ connections: repositories.connections, tokens });
    repositories.connections.create({
      name: "github.com",
      kind: "github",
      baseUrl: "https://github.com",
    });
    let current = "app";
    const repos = createRepoService({
      repos: repositories.repos,
      connections,
      rename: {
        tasks: repositories.tasks,
        transaction: repositories.transaction,
        busyTaskIds: () => [],
        backfillRunning: () => false,
        locks: createRepoRenameLocks(),
        github: {
          currentName: () => Promise.resolve(current),
          renameRepo: (_remote, name) => {
            renamed.push(name);
            current = name;
            return Promise.resolve();
          },
        },
      },
    });
    renameApp = new Hono()
      .onError(errorResponse)
      .route("/api/repos", repoRoutes(repos, { broadcast: (event) => events.push(event) }));
  });

  function rename(id: string, body: unknown) {
    return renameApp.request(`http://localhost/api/repos/${id}/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function registered(withTask: boolean) {
    const path = gitRepo("app");
    git(path, "remote", "add", "origin", "git@github.com:acme/app.git");
    git(path, "config", "user.name", "Test");
    git(path, "config", "user.email", "test@example.com");
    git(path, "config", "commit.gpgsign", "false");
    commit(path, "README.md");
    const repo = repositories.repos.create({
      path,
      name: "app",
      remoteUrl: "git@github.com:acme/app.git",
    });
    if (!withTask) return { repo, task: undefined };
    const task = repositories.tasks.create({
      title: "t1",
      origin: { kind: "free-text" },
      repoId: repo.id,
    });
    const worktree = join(root, "app.worktrees", task.id);
    git(path, "worktree", "add", "--quiet", "-b", `task-${task.id}`, worktree);
    const ready = repositories.tasks.update(task.id, {
      worktreePath: worktree,
      status: "needs-you",
    });
    return { repo, task: ready };
  }

  it("rejects an invalid name", async () => {
    const { repo } = await registered(false);
    expect((await rename(repo.id, { name: "x.git" })).status).toBe(400);
    expect((await rename(repo.id, {})).status).toBe(400);
    expect(renamed).toEqual([]);
  });

  it("is a conflict while a task in the repo runs", async () => {
    const { repo, task } = await registered(true);
    repositories.tasks.update(task!.id, { status: "running" });
    const res = await rename(repo.id, { name: "shop" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("t1");
    expect(renamed).toEqual([]);
  });

  it("renames, returns the result without secrets and broadcasts moved tasks", async () => {
    const { repo, task } = await registered(true);
    const res = await rename(repo.id, { name: "shop" });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/token/i);
    const result = repoRenameResultSchema.parse(JSON.parse(text));
    expect(result).toMatchObject({
      completed: ["github", "origin", "folder", "records"],
      failed: null,
      repo: { name: "shop", path: join(root, "shop") },
    });
    expect(renamed).toEqual(["shop"]);
    const moved = repositories.tasks.get(task!.id)!;
    expect(moved.worktreePath).toBe(join(root, "shop.worktrees", task!.id));
    expect(events).toEqual([{ type: "task.upserted", payload: { task: moved } }]);
  });
});

describe("repo relocate route", () => {
  let relocateApp: Hono;
  let repositories: ReturnType<typeof createRepositories>;
  let events: ServerEvent[];

  /** The routes over a rename service whose folder moves go through `fsRename`. */
  function build(fsRename?: (from: string, to: string) => Promise<void>): Hono {
    const tokens = createConnectionTokens({
      store: createMemorySecretStore(),
      connections: repositories.connections,
      env: {},
    });
    const connections = createConnectionService({ connections: repositories.connections, tokens });
    const repos = createRepoService({
      repos: repositories.repos,
      connections,
      rename: {
        tasks: repositories.tasks,
        transaction: repositories.transaction,
        busyTaskIds: () => [],
        backfillRunning: () => false,
        locks: createRepoRenameLocks(),
        github: {
          currentName: () => Promise.resolve("app"),
          renameRepo: () => Promise.resolve(),
        },
        ...(fsRename ? { fsRename } : {}),
      },
    });
    return new Hono()
      .onError(errorResponse)
      .route("/api/repos", repoRoutes(repos, { broadcast: (event) => events.push(event) }));
  }

  beforeEach(() => {
    events = [];
    repositories = createRepositories(opened.db);
    repositories.connections.create({
      name: "github.com",
      kind: "github",
      baseUrl: "https://github.com",
    });
    relocateApp = build();
  });

  function relocate(id: string, body: unknown) {
    return relocateApp.request(`http://localhost/api/repos/${id}/relocate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function registered(withTask: boolean) {
    const path = gitRepo("app");
    git(path, "remote", "add", "origin", "git@github.com:acme/app.git");
    git(path, "config", "user.name", "Test");
    git(path, "config", "user.email", "test@example.com");
    git(path, "config", "commit.gpgsign", "false");
    commit(path, "README.md");
    const repo = repositories.repos.create({
      path,
      name: "app",
      remoteUrl: "git@github.com:acme/app.git",
    });
    if (!withTask) return { repo, task: undefined };
    const task = repositories.tasks.create({
      title: "t1",
      origin: { kind: "free-text" },
      repoId: repo.id,
    });
    const worktree = join(root, "app.worktrees", task.id);
    git(path, "worktree", "add", "--quiet", "-b", `task-${task.id}`, worktree);
    const ready = repositories.tasks.update(task.id, {
      worktreePath: worktree,
      status: "needs-you",
    });
    return { repo, task: ready };
  }

  it("rejects a missing or blank path", async () => {
    const { repo } = await registered(false);
    expect((await relocate(repo.id, {})).status).toBe(400);
    expect((await relocate(repo.id, { path: "" })).status).toBe(400);
    expect(events).toEqual([]);
  });

  it("points the repo at the folder the user moved, moves its worktrees and broadcasts moved tasks", async () => {
    const { repo, task } = await registered(true);
    renameSync(join(root, "app"), join(root, "shop"));
    const res = await relocate(repo.id, { path: join(root, "shop") });
    expect(res.status).toBe(200);
    const result = repoRelocateResultSchema.parse(await res.json());
    expect(result.repo).toMatchObject({ name: "shop", path: join(root, "shop") });
    const moved = repositories.tasks.get(task!.id)!;
    expect(moved.worktreePath).toBe(join(root, "shop.worktrees", task!.id));
    expect(events).toEqual([{ type: "task.upserted", payload: { task: moved } }]);
  });

  it("is a conflict while a task in the repo runs", async () => {
    const { repo, task } = await registered(true);
    repositories.tasks.update(task!.id, { status: "running" });
    renameSync(join(root, "app"), join(root, "shop"));
    const res = await relocate(repo.id, { path: join(root, "shop") });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("t1");
    expect(events).toEqual([]);
  });

  it("is a conflict with a hint when the worktrees cannot move to another drive", async () => {
    const { repo, task } = await registered(true);
    renameSync(join(root, "app"), join(root, "shop"));
    relocateApp = build(async () => {
      throw Object.assign(new Error("x"), { code: "EXDEV" });
    });
    const res = await relocate(repo.id, { path: join(root, "shop") });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("another drive");
    expect(repositories.tasks.get(task!.id)!.worktreePath).toBe(
      join(root, "app.worktrees", task!.id),
    );
    expect(events).toEqual([]);
  });

  it("is a bad request while the old folder still exists", async () => {
    const { repo } = await registered(false);
    const other = gitRepo("other");
    const res = await relocate(repo.id, { path: other });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("still exists");
    expect(events).toEqual([]);
  });
});

describe("code view routes", () => {
  /** A git repo on `main` with one commit, under the temp root. */
  function committedRepo(name: string): string {
    const path = join(root, name);
    copySeedRepo(path, seedReadme);
    return path;
  }

  async function register(path: string) {
    const res = await request("/api/repos", { method: "POST", body: { path } });
    return repoSchema.parse(await res.json());
  }

  function commitRequest(id: string, body: unknown) {
    return request(`/api/repos/${id}/code/commit`, { method: "POST", body });
  }

  it("needs a path to read a file", async () => {
    const repo = await register(committedRepo("app"));
    const res = await request(`/api/repos/${repo.id}/code/file`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "path is required" });
  });

  it("answers 404 for a file git does not list and for a gitignored one", async () => {
    const path = committedRepo("app");
    writeFileSync(join(path, ".gitignore"), ".env\n");
    git(path, "add", "-A");
    git(path, "commit", "--quiet", "-m", "ignore secrets");
    writeFileSync(join(path, ".env"), "SECRET=1\n");
    const repo = await register(path);

    const missing = await request(`/api/repos/${repo.id}/code/file?path=nope.txt`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "nope.txt is not a file in the repo" });

    const ignored = await request(`/api/repos/${repo.id}/code/file?path=.env`);
    expect(ignored.status).toBe(404);
    expect(await ignored.text()).not.toContain("SECRET");
  });

  describe("raw images", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';

    async function imageRepo() {
      const path = committedRepo("app");
      writeFileSync(join(path, ".gitignore"), "secret.png\n");
      writeFileSync(join(path, "a.png"), png);
      writeFileSync(join(path, "d.svg"), svg);
      git(path, "add", "-A");
      git(path, "commit", "--quiet", "-m", "images");
      writeFileSync(join(path, "secret.png"), png);
      return register(path);
    }

    it("needs a path", async () => {
      const repo = await register(committedRepo("app"));
      const res = await request(`/api/repos/${repo.id}/code/raw`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "path is required" });
    });

    it("serves a committed png inline with the sandboxing headers", async () => {
      const repo = await imageRepo();
      const res = await request(`/api/repos/${repo.id}/code/raw?path=a.png`);
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer())).toEqual(png);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''a.png");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("no-cache");
    });

    it("serves a committed svg under the sandboxing CSP and nosniff", async () => {
      const repo = await imageRepo();
      const res = await request(`/api/repos/${repo.id}/code/raw?path=d.svg`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(svg);
      expect(res.headers.get("content-type")).toBe("image/svg+xml");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    });

    it("answers 404 for a missing image, an ignored image and a non-image", async () => {
      const repo = await imageRepo();
      for (const path of ["nope.png", "secret.png", "README.md"]) {
        const res = await request(`/api/repos/${repo.id}/code/raw?path=${path}`);
        expect(res.status, path).toBe(404);
      }
    });
  });

  it("answers 400 for an empty message or a missing branch", async () => {
    const repo = await register(committedRepo("app"));
    expect((await commitRequest(repo.id, { message: "", branch: "main" })).status).toBe(400);
    expect((await commitRequest(repo.id, { message: "fix it" })).status).toBe(400);
  });

  it("answers 409 when a hook rejects the commit", async () => {
    const path = committedRepo("app");
    const repo = await register(path);
    writeFileSync(join(path, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho nope >&2\nexit 1\n", {
      mode: 0o755,
    });
    writeFileSync(join(path, "README.md"), "changed\n");

    const res = await commitRequest(repo.id, { message: "fix it", branch: "main" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it("answers 409 when the checkout is not on the branch given", async () => {
    const path = committedRepo("app");
    const repo = await register(path);
    writeFileSync(join(path, "README.md"), "changed\n");

    const res = await commitRequest(repo.id, { message: "fix it", branch: "feature" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.stringContaining("not feature") });
  });

  it("commits the changes and answers with the new head and branch", async () => {
    const path = committedRepo("app");
    const repo = await register(path);
    writeFileSync(join(path, "README.md"), "changed\n");
    writeFileSync(join(path, "new.txt"), "new\n");

    const res = await commitRequest(repo.id, { message: "fix it", branch: "main" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sha: git(path, "rev-parse", "HEAD"), branch: "main" });
    expect(git(path, "log", "-1", "--format=%s")).toBe("chore: fix it");
    expect(git(path, "status", "--porcelain")).toBe("");
  });

  it("lists the working copy with no in-repo task holding it", async () => {
    const path = committedRepo("app");
    const repo = await register(path);
    writeFileSync(join(path, "new.txt"), "new\n");

    const res = await request(`/api/repos/${repo.id}/code/tree`);
    expect(res.status).toBe(200);
    expect(repoTreeSchema.parse(await res.json())).toEqual({
      branch: "main",
      files: [
        { path: "README.md", change: null },
        { path: "new.txt", change: "untracked" },
      ],
      activeInRepoTask: null,
    });
  });
});
