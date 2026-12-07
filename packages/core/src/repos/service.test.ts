import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MissingCredentialError, createConnectionService } from "../connections/service.js";
import type { OpenedDatabase } from "../db/database.js";
import { copySeedRepo, copySeedRepoWithOrigin, openTestDatabase } from "../testing/index.js";
import { createRepositories, type Repositories } from "../db/repositories.js";
import { worktreePathFor } from "../git/branches.js";
import { createInRepoClaims } from "../pipeline/workspace.js";
import { createMemorySecretStore } from "../secrets/secret-store.js";
import { createConnectionTokens } from "../secrets/tokens.js";
import { RepoRenamingError, createRepoRenameLocks, type RepoRenameLocks } from "./rename-lock.js";
import {
  InvalidRepoError,
  RepoBusyError,
  RepoCommitError,
  RepoInUseError,
  RepoNotFoundError,
  RepoPushError,
  RepoRenameStepError,
  StaleRepoError,
  checkReferenceRepoIds,
  createRepoService,
  referenceReposFrom,
  referenceReposOf,
  type RepoService,
  type RepoServiceOptions,
} from "./service.js";

let opened: OpenedDatabase;
let r: Repositories;
let service: RepoService;
let root: string;

beforeEach(() => {
  opened = openTestDatabase(":memory:");
  r = createRepositories(opened.db);
  const tokens = createConnectionTokens({
    store: createMemorySecretStore(),
    connections: r.connections,
    env: {},
  });
  const connections = createConnectionService({ connections: r.connections, tokens });
  service = createRepoService({ repos: r.repos, connections });
  root = realpathSync(mkdtempSync(join(tmpdir(), "blackwall-repos-")));
});

afterEach(() => {
  opened.close();
  rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/** A real git repo under the temp root, optionally with an `origin` remote. */
function gitRepo(segments: string[], remote?: string): string {
  const path = join(root, ...segments);
  mkdirSync(path, { recursive: true });
  git(path, "init", "--quiet");
  if (remote) git(path, "remote", "add", "origin", remote);
  return path;
}

describe("repo service", () => {
  it("registers a repo with its origin, connection and suggested checks", async () => {
    const connection = r.connections.create({
      name: "acme.ghe.com",
      kind: "github",
      baseUrl: "https://acme.ghe.com",
    });
    const path = gitRepo(["app"], "git@acme.ghe.com:team/app.git");
    writeFileSync(join(path, "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));

    const repo = await service.add({ path });
    expect(repo).toMatchObject({
      path,
      name: "app",
      remoteUrl: "git@acme.ghe.com:team/app.git",
      connectionId: connection.id,
      checkCommands: ["npm run test"],
      defaultCli: "claude",
      defaultOrigin: "jira-issue",
      maxBacklogTasks: null,
      defaultBranch: "main",
    });
    expect(service.list()).toEqual([{ ...repo, exists: true, renamePending: null }]);
  });

  it("stores the given CLI environment when registering", async () => {
    const path = gitRepo(["app"]);
    const repo = await service.add({ path, cliEnv: { claude: { CLAUDE_CONFIG_DIR: "/b" } } });
    expect(service.get(repo.id).cliEnv).toEqual({ claude: { CLAUDE_CONFIG_DIR: "/b" } });
  });

  it("keeps given check commands, including none", async () => {
    const path = gitRepo(["app"]);
    writeFileSync(join(path, "go.mod"), "");
    const repo = await service.add({ path, name: "My app", checkCommands: [] });
    expect(repo).toMatchObject({ name: "My app", remoteUrl: null, connectionId: null });
    expect(repo.checkCommands).toEqual([]);
    expect(await service.suggestChecks(repo.id)).toEqual(["go build ./...", "go test ./..."]);
  });

  it("suggests setup commands from lockfiles and keeps given ones, including none", async () => {
    const suggested = gitRepo(["app"]);
    writeFileSync(join(suggested, "pnpm-lock.yaml"), "");
    expect((await service.add({ path: suggested })).setupCommands).toEqual([
      "pnpm install --frozen-lockfile",
    ]);
    const given = gitRepo(["given"]);
    writeFileSync(join(given, "go.sum"), "");
    const repo = await service.add({ path: given, setupCommands: [] });
    expect(repo.setupCommands).toEqual([]);
    expect(await service.suggestSetup(repo.id)).toEqual(["go mod download"]);
    const explicit = await service.add({
      path: gitRepo(["explicit"]),
      setupCommands: ["make deps"],
    });
    expect(explicit.setupCommands).toEqual(["make deps"]);
  });

  it("suggests run commands from package.json scripts", async () => {
    const path = gitRepo(["app"]);
    writeFileSync(join(path, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    writeFileSync(join(path, "pnpm-lock.yaml"), "");
    const repo = await service.add({ path });
    expect(repo.runCommands).toEqual(["pnpm run dev"]);
    r.repos.update(repo.id, { runCommands: [] });
    writeFileSync(join(path, "package.json"), JSON.stringify({ scripts: { start: "node ." } }));
    expect(await service.suggestRun(repo.id)).toEqual(["pnpm run start"]);
  });

  it("leaves the connection empty for unknown hosts and local remotes", async () => {
    const github = await service.add({ path: gitRepo(["a"], "https://github.com/acme/a.git") });
    const local = await service.add({ path: gitRepo(["b"], root) });
    expect(github.connectionId).toBeNull();
    expect(local.connectionId).toBeNull();
  });

  it("rejects relative paths, plain folders, worktrees and duplicates", async () => {
    await expect(service.add({ path: "relative/app" })).rejects.toThrow(InvalidRepoError);
    await expect(service.add({ path: join(root, "missing") })).rejects.toThrow(/not a folder/);
    mkdirSync(join(root, "plain"));
    await expect(service.add({ path: join(root, "plain") })).rejects.toThrow(/not the root/);
    mkdirSync(join(root, "wt"));
    writeFileSync(join(root, "wt", ".git"), "gitdir: /code/app/.git/worktrees/wt\n");
    await expect(service.add({ path: join(root, "wt") })).rejects.toThrow(/worktree/);
    const path = gitRepo(["app"]);
    await service.add({ path });
    await expect(service.add({ path: join(path, ".") })).rejects.toThrow(/already registered/);
  });

  it("registers every repo found by a folder scan and skips registered ones", async () => {
    const paths = [
      gitRepo(["a"]),
      gitRepo(["group", "b"], "https://github.com/acme/b.git"),
      gitRepo(["group", "c"]),
    ];
    gitRepo(["node_modules", "dep"]);
    await service.add({ path: paths[0]! });

    const first = await service.scan({ root });
    expect(first.added.map((repo) => repo.path)).toEqual([paths[1], paths[2]]);
    expect(first.skipped).toEqual([paths[0]]);
    expect(service.list()).toHaveLength(paths.length);
    expect(first.added[0]?.remoteUrl).toBe("https://github.com/acme/b.git");

    const again = await service.scan({ root, maxDepth: 2 });
    expect(again.added).toEqual([]);
    expect(again.skipped).toEqual(paths);
  });

  it("reorders repos when every repo is listed exactly once", async () => {
    const [a, b, c] = [
      await service.add({ path: gitRepo(["a"]) }),
      await service.add({ path: gitRepo(["b"]) }),
      await service.add({ path: gitRepo(["c"]) }),
    ];
    const names = () => service.list().map((repo) => repo.name);
    expect(names()).toEqual(["a", "b", "c"]);

    expect(service.reorder([c!.id, a!.id, b!.id]).map((repo) => repo.name)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(names()).toEqual(["c", "a", "b"]);

    expect(() => service.reorder([a!.id, b!.id])).toThrow(InvalidRepoError);
    expect(() => service.reorder([a!.id, b!.id, c!.id, "other"])).toThrow(InvalidRepoError);
    expect(() => service.reorder([a!.id, b!.id, "other"])).toThrow(InvalidRepoError);
    expect(() => service.reorder([a!.id, a!.id, b!.id])).toThrow(InvalidRepoError);
    expect(names()).toEqual(["c", "a", "b"]);

    service.update(b!.id, { favorite: true });
    expect(names()).toEqual(["b", "c", "a"]);
  });

  it("warns about and removes a repo whose folder is gone when it is used", async () => {
    const path = gitRepo(["app"]);
    const repo = await service.add({ path });
    expect(service.use(repo.id)).toEqual(repo);

    rmSync(path, { recursive: true, force: true });
    expect(service.list()).toEqual([{ ...repo, exists: false, renamePending: null }]);
    const error = (() => {
      try {
        service.use(repo.id);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(StaleRepoError);
    expect(error).toMatchObject({ removed: true, repo: { id: repo.id } });
    expect((error as Error).message).toMatch(/no longer exists .* removed from the registry/);
    expect(service.list()).toEqual([]);
    expect(() => service.use(repo.id)).toThrow(RepoNotFoundError);
  });

  it("keeps a stale repo that tasks still reference", async () => {
    const path = gitRepo(["app"]);
    const repo = await service.add({ path });
    r.tasks.create({ title: "t", origin: { kind: "free-text" }, repoId: repo.id });
    rmSync(path, { recursive: true, force: true });
    expect(() => service.use(repo.id)).toThrow(StaleRepoError);
    expect(service.list()).toHaveLength(1);
    expect(() => service.delete(repo.id)).toThrow(RepoInUseError);
  });

  it("keeps a stale repo with notes, backlog, chats or Discover conversations", async () => {
    const seeds: ((repoId: string) => void)[] = [
      (repoId) => r.memories.create({ repoId, kind: "convention", text: "Use pnpm" }),
      (repoId) => r.backlogItems.insert({ repoId, title: "Later", origin: { kind: "free-text" } }),
      (repoId) => r.chatMessages.insert({ repoId, taskId: null, role: "user", text: "hi" }),
      (repoId) => r.explorations.insert({ title: "Explore", repoIds: ["other", repoId] }),
    ];
    for (const [index, seed] of seeds.entries()) {
      const path = gitRepo([`app${index}`]);
      const repo = await service.add({ path });
      seed(repo.id);
      rmSync(path, { recursive: true, force: true });
      const error = (() => {
        try {
          service.use(repo.id);
        } catch (e) {
          return e;
        }
      })();
      expect(error).toBeInstanceOf(StaleRepoError);
      expect(error).toMatchObject({ removed: false });
      expect((error as Error).message).toContain("set its new path in Settings");
      expect(service.get(repo.id)).toBeDefined();
    }
  });

  it("updates names and check commands, refreshes remotes and deletes", async () => {
    const path = gitRepo(["app"]);
    const repo = await service.add({ path, checkCommands: ["make"] });
    expect(service.update(repo.id, { name: "App", checkCommands: [] })).toMatchObject({
      name: "App",
      checkCommands: [],
    });
    expect(service.update(repo.id, { setupCommands: ["npm ci"] }).setupCommands).toEqual([
      "npm ci",
    ]);
    expect(service.update(repo.id, { runCommands: ["pnpm dev"] }).runCommands).toEqual([
      "pnpm dev",
    ]);
    expect(() => service.update(repo.id, { name: " " })).toThrow(InvalidRepoError);
    expect(service.update(repo.id, { defaultCli: "copilot" })).toMatchObject({
      name: "App",
      defaultCli: "copilot",
    });
    expect(service.get(repo.id).defaultCli).toBe("copilot");
    expect(repo.cliEnv).toEqual({});
    expect(
      service.update(repo.id, { cliEnv: { claude: { CLAUDE_CONFIG_DIR: "/b", X: " y " } } }).cliEnv,
    ).toEqual({ claude: { CLAUDE_CONFIG_DIR: "/b", X: " y " } });
    expect(service.update(repo.id, { name: "App" }).cliEnv).toEqual({
      claude: { CLAUDE_CONFIG_DIR: "/b", X: " y " },
    });
    expect(service.update(repo.id, { cliEnv: { copilot: { COPILOT_HOME: "/d" } } }).cliEnv).toEqual(
      { copilot: { COPILOT_HOME: "/d" } },
    );
    expect(() => service.update(repo.id, { cliEnv: { claude: { "A-B": "x" } } })).toThrow(
      InvalidRepoError,
    );
    // OpenCode is no longer a supported CLI.
    expect(() => service.update(repo.id, { cliEnv: { opencode: { X: "y" } } } as never)).toThrow(
      InvalidRepoError,
    );
    expect(service.update(repo.id, { defaultOrigin: "github-pr" })).toMatchObject({
      name: "App",
      defaultOrigin: "github-pr",
    });
    expect(service.get(repo.id).defaultOrigin).toBe("github-pr");
    expect(service.update(repo.id, { defaultInRepo: true })).toMatchObject({ defaultInRepo: true });
    expect(service.get(repo.id).defaultInRepo).toBe(true);
    expect(service.update(repo.id, { maxBacklogTasks: 2 })).toMatchObject({ maxBacklogTasks: 2 });
    expect(service.get(repo.id).maxBacklogTasks).toBe(2);
    expect(service.update(repo.id, { name: "App" }).maxBacklogTasks).toBe(2);
    expect(service.update(repo.id, { maxBacklogTasks: null }).maxBacklogTasks).toBeNull();
    expect(() => service.update(repo.id, { maxBacklogTasks: 0 })).toThrow(InvalidRepoError);
    expect(service.update(repo.id, { watchCi: false }).watchCi).toBe(false);
    expect(service.get(repo.id).watchCi).toBe(false);
    expect(service.update(repo.id, { jiraProject: " ABC " }).jiraProject).toBe("ABC");
    expect(service.get(repo.id).jiraProject).toBe("ABC");
    expect(() => service.update(repo.id, { jiraProject: "abc" })).toThrow(InvalidRepoError);
    expect(service.update(repo.id, { jiraProject: null }).jiraProject).toBeNull();
    expect(service.update(repo.id, { defaultBranch: " trunk " })).toMatchObject({
      defaultBranch: "trunk",
    });
    expect(service.get(repo.id).defaultBranch).toBe("trunk");
    expect(() => service.update(repo.id, { defaultBranch: "-x" })).toThrow(InvalidRepoError);
    expect(() => service.update(repo.id, { defaultBranch: "" })).toThrow(InvalidRepoError);
    expect(service.update(repo.id, { favorite: true })).toMatchObject({ favorite: true });

    const connection = r.connections.create({
      name: "github.com",
      kind: "github",
      baseUrl: "https://github.com",
    });
    git(path, "remote", "add", "origin", "https://github.com/acme/app.git");
    expect(await service.refresh(repo.id)).toMatchObject({
      remoteUrl: "https://github.com/acme/app.git",
      connectionId: connection.id,
    });

    service.delete(repo.id);
    expect(service.list()).toEqual([]);
    expect(() => service.delete(repo.id)).toThrow(RepoNotFoundError);
  });

  it("patches one CLI's variables and keeps the others", async () => {
    const path = gitRepo(["app"]);
    const repo = await service.add({ path, name: "App" });
    service.update(repo.id, {
      cliEnv: { claude: { KEEP: "1", OLD: "x" }, copilot: { C: "2" } },
    });

    const patched = service.patchCliEnv(repo.id, {
      cli: "claude",
      set: [
        { name: "NEW", value: "3" },
        { name: "OLD", value: "y" },
      ],
      unset: ["KEEP"],
    });
    expect(patched.cliEnv).toEqual({ claude: { OLD: "y", NEW: "3" }, copilot: { C: "2" } });
    expect(patched).toMatchObject({ id: repo.id, path, name: "App" });
    expect(service.get(repo.id)).toEqual(patched);
  });

  it("refuses to patch an unknown repo", () => {
    expect(() =>
      service.patchCliEnv("missing", { cli: "claude", set: [{ name: "A", value: "1" }] }),
    ).toThrow(RepoNotFoundError);
  });

  it("refuses an empty patch", async () => {
    const repo = await service.add({ path: gitRepo(["app"]) });
    expect(() => service.patchCliEnv(repo.id, { cli: "claude" })).toThrow(InvalidRepoError);
    expect(service.get(repo.id).cliEnv).toEqual({});
  });

  it("fills missing remotes from existing folders and skips missing ones", async () => {
    const connection = r.connections.create({
      name: "github.com",
      kind: "github",
      baseUrl: "https://github.com",
    });
    const path = gitRepo(["app"], "git@github.com:acme/app.git");
    const imported = r.repos.create({ path, name: "app" });
    const gone = r.repos.create({ path: join(root, "gone"), name: "gone" });

    await service.fillMissingRemotes();
    expect(r.repos.get(imported.id)).toMatchObject({
      remoteUrl: "git@github.com:acme/app.git",
      remoteKey: "github.com/acme/app",
      connectionId: connection.id,
    });
    expect(r.repos.get(gone.id)?.remoteUrl).toBeNull();
  });
});

describe("agent trust", () => {
  it("starts locked with project MCP and hooks off, and updates all three", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    expect(app).toMatchObject({
      agentTrust: "locked",
      trustProjectMcp: false,
      trustProjectHooks: false,
    });

    expect(
      service.update(app.id, {
        agentTrust: "trusted",
        trustProjectMcp: true,
        trustProjectHooks: true,
      }),
    ).toMatchObject({ agentTrust: "trusted", trustProjectMcp: true, trustProjectHooks: true });
    expect(service.get(app.id)).toMatchObject({
      agentTrust: "trusted",
      trustProjectMcp: true,
      trustProjectHooks: true,
    });

    expect(service.update(app.id, { agentTrust: "unrestricted" }).agentTrust).toBe("unrestricted");
    expect(service.update(app.id, { trustProjectHooks: false })).toMatchObject({
      agentTrust: "unrestricted",
      trustProjectMcp: true,
      trustProjectHooks: false,
    });
    expect(() => service.update(app.id, { agentTrust: "wide-open" as "locked" })).toThrow(
      InvalidRepoError,
    );
  });
});

describe("reference repos", () => {
  it("accepts other registered repos and rejects itself, unknown ids and duplicates", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    const lib = await service.add({ path: gitRepo(["lib"]) });
    expect(app.referenceRepoIds).toEqual([]);
    expect(service.update(app.id, { referenceRepoIds: [lib.id] }).referenceRepoIds).toEqual([
      lib.id,
    ]);
    expect(service.get(app.id).referenceRepoIds).toEqual([lib.id]);

    expect(() => service.update(app.id, { referenceRepoIds: [app.id] })).toThrow(
      /its own reference repo/,
    );
    expect(() => service.update(app.id, { referenceRepoIds: ["missing"] })).toThrow(
      InvalidRepoError,
    );
    expect(() => service.update(app.id, { referenceRepoIds: [lib.id, lib.id] })).toThrow(
      /only once/,
    );
    expect(service.get(app.id).referenceRepoIds).toEqual([lib.id]);
    expect(service.update(app.id, { referenceRepoIds: [] }).referenceRepoIds).toEqual([]);
  });

  it("drops a deleted repo from every other repo's list", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    const lib = await service.add({ path: gitRepo(["lib"]) });
    const api = await service.add({ path: gitRepo(["api"]) });
    service.update(app.id, { referenceRepoIds: [lib.id, api.id] });
    service.update(api.id, { referenceRepoIds: [lib.id] });

    service.delete(lib.id);
    expect(service.get(app.id).referenceRepoIds).toEqual([api.id]);
    expect(service.get(api.id).referenceRepoIds).toEqual([]);
  });

  it("drops a stale repo removed on use from every other repo's list", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    const libPath = gitRepo(["lib"]);
    const lib = await service.add({ path: libPath });
    service.update(app.id, { referenceRepoIds: [lib.id] });
    rmSync(libPath, { recursive: true, force: true });
    expect(() => service.use(lib.id)).toThrow(StaleRepoError);
    expect(service.get(app.id).referenceRepoIds).toEqual([]);
  });

  it("resolves names and paths, skipping missing folders, unknown ids and the repo itself", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    const lib = await service.add({ path: gitRepo(["lib"]) });
    const goneDir = gitRepo(["gone"]);
    const gone = await service.add({ path: goneDir });
    service.update(app.id, { referenceRepoIds: [lib.id, gone.id] });
    rmSync(goneDir, { recursive: true, force: true });
    // Ids written behind the service's back (e.g. an older import) are skipped too.
    r.repos.update(app.id, {
      referenceRepoIds: [...service.get(app.id).referenceRepoIds, app.id, "missing"],
    });

    expect(referenceReposOf(r.repos, app.id)).toEqual([{ name: "lib", path: lib.path }]);
    expect(referenceReposOf(r.repos, lib.id)).toEqual([]);
    expect(referenceReposOf(r.repos, "missing")).toEqual([]);
  });

  it("resolves a given list the same way, whatever the repo's own list says", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    const lib = await service.add({ path: gitRepo(["lib"]) });
    const api = await service.add({ path: gitRepo(["api"]) });
    const goneDir = gitRepo(["gone"]);
    const gone = await service.add({ path: goneDir });
    service.update(app.id, { referenceRepoIds: [api.id] });
    rmSync(goneDir, { recursive: true, force: true });

    expect(referenceReposFrom(r.repos, app.id, [lib.id, gone.id, app.id, "missing"])).toEqual([
      { name: "lib", path: lib.path },
    ]);
    expect(referenceReposFrom(r.repos, app.id, [])).toEqual([]);
  });

  it("checks a picked list: other registered repos only", async () => {
    const app = await service.add({ path: gitRepo(["app"]) });
    const lib = await service.add({ path: gitRepo(["lib"]) });
    expect(() => checkReferenceRepoIds(r.repos, app.id, [lib.id])).not.toThrow();
    expect(() => checkReferenceRepoIds(r.repos, app.id, [])).not.toThrow();
    expect(() => checkReferenceRepoIds(r.repos, app.id, [app.id])).toThrow(
      /its own reference repo/,
    );
    expect(() => checkReferenceRepoIds(r.repos, app.id, ["missing"])).toThrow(
      /Reference repo missing not found/,
    );
    expect(() => service.checkReferenceRepos(app.id, ["missing"])).toThrow(InvalidRepoError);
  });
});

describe("pushing main", () => {
  let origin: string;
  let path: string;

  function out(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  }

  function configure(dir: string): void {
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "commit.gpgsign", "false");
    git(dir, "config", "core.autocrlf", "false");
  }

  function commit(dir: string, file: string): string {
    writeFileSync(join(dir, file), `${file}\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", `edit ${file}`);
    return out(dir, "rev-parse", "HEAD");
  }

  /** A clone of a bare origin with one pushed commit on `branch`. */
  function cloneWithOrigin(branch = "main"): void {
    origin = join(root, "origin.git");
    path = join(root, "app");
    if (branch === "main") {
      copySeedRepoWithOrigin(path, origin, {
        files: { "README.md": "README.md\n" },
        message: "edit README.md",
      });
      return;
    }
    git(root, "init", "--quiet", "--bare", "-b", branch, origin);
    mkdirSync(path);
    git(path, "init", "--quiet", "-b", branch);
    configure(path);
    git(path, "remote", "add", "origin", origin);
    commit(path, "README.md");
    git(path, "push", "--quiet", "origin", branch);
  }

  it("pushes local main to origin", async () => {
    cloneWithOrigin();
    const repo = await service.add({ path });
    const sha = commit(path, "a.txt");
    expect(await service.sync(repo.id)).toEqual({ branch: "main", ahead: 1, behind: 0 });

    expect(await service.push(repo.id)).toEqual({ branch: "main", ahead: 0, behind: 0 });
    expect(out(origin, "rev-parse", "refs/heads/main")).toBe(sha);
  });

  it("pushes main while another branch is checked out", async () => {
    cloneWithOrigin();
    const repo = await service.add({ path });
    git(path, "checkout", "--quiet", "-b", "feature");
    const sha = commit(path, "b.txt");
    git(path, "update-ref", "refs/heads/main", sha);

    await service.push(repo.id);
    expect(out(origin, "rev-parse", "refs/heads/main")).toBe(sha);
    expect(() => out(origin, "rev-parse", "--verify", "--quiet", "refs/heads/feature")).toThrow();
  });

  it("refuses when there is nothing to push or no origin main", async () => {
    cloneWithOrigin();
    const repo = await service.add({ path });
    await expect(service.push(repo.id)).rejects.toThrow("Nothing to push");

    const bare = await service.add({ path: gitRepo(["bare"]) });
    expect(await service.sync(bare.id)).toBeNull();
    await expect(service.push(bare.id)).rejects.toThrow(InvalidRepoError);
  });

  it("refuses a diverged main and leaves the remote alone", async () => {
    cloneWithOrigin();
    const repo = await service.add({ path });
    const other = join(root, "other");
    git(root, "clone", "--quiet", origin, other);
    configure(other);
    const remoteSha = commit(other, "theirs.txt");
    git(other, "push", "--quiet", "origin", "main");
    git(path, "fetch", "--quiet", "origin");
    commit(path, "ours.txt");

    expect(await service.sync(repo.id)).toEqual({ branch: "main", ahead: 1, behind: 1 });
    await expect(service.push(repo.id)).rejects.toThrow("pull first");
    expect(out(origin, "rev-parse", "refs/heads/main")).toBe(remoteSha);
  });

  it("reports git's refusal as a push error", async () => {
    cloneWithOrigin();
    const repo = await service.add({ path });
    writeFileSync(join(origin, "hooks", "pre-receive"), "#!/bin/sh\necho nope >&2\nexit 1\n", {
      mode: 0o755,
    });
    commit(path, "a.txt");

    const error = await service.push(repo.id).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RepoPushError);
    expect((error as Error).message).toContain("nope");
  });

  it("says what to do when the remote cannot be reached, without credentials", async () => {
    cloneWithOrigin();
    const repo = await service.add({ path });
    git(path, "remote", "set-url", "--push", "origin", "http://user:secret@127.0.0.1:1/app.git");
    commit(path, "a.txt");

    const error = await service.push(repo.id).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RepoPushError);
    expect((error as Error).message).toMatch(
      /^Could not reach the remote\. Check the connection and retry\. \(fatal: unable to access 'http:\/\/127\.0\.0\.1:1\/app\.git\/'/,
    );
    expect((error as Error).message).not.toContain("secret");
    // Windows retries the refused connect for ~10s on its own, longer under a full test run.
  }, 45_000);

  it("tracks the repo's default branch", async () => {
    cloneWithOrigin("trunk");
    const repo = await service.add({ path });
    service.update(repo.id, { defaultBranch: "trunk" });
    const sha = commit(path, "a.txt");

    expect(await service.sync(repo.id)).toEqual({ branch: "trunk", ahead: 1, behind: 0 });
    await service.push(repo.id);
    expect(out(origin, "rev-parse", "refs/heads/trunk")).toBe(sha);
  });
});

describe("rename", () => {
  let locks: RepoRenameLocks;
  let github: {
    calls: [string, string][];
    name: string;
    currentName: (remote: string) => Promise<string>;
    renameRepo: (remote: string, name: string) => Promise<void>;
  };
  let busyIds: string[];
  let backfilling: boolean;

  function renamer(fsRename?: (from: string, to: string) => Promise<void>): RepoService {
    const tokens = createConnectionTokens({
      store: createMemorySecretStore(),
      connections: r.connections,
      env: {},
    });
    return createRepoService({
      repos: r.repos,
      connections: createConnectionService({ connections: r.connections, tokens }),
      rename: {
        tasks: r.tasks,
        transaction: r.transaction,
        busyTaskIds: () => busyIds,
        backfillRunning: () => backfilling,
        locks,
        github,
        ...(fsRename ? { fsRename } : {}),
      },
    });
  }

  /** Moves folders, except that `app.worktrees` is held open as on Windows. */
  const busyWorktrees = async (from: string, to: string) => {
    if (from.endsWith("app.worktrees")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    await rename(from, to);
  };

  beforeEach(() => {
    locks = createRepoRenameLocks();
    busyIds = [];
    backfilling = false;
    github = {
      calls: [],
      name: "app",
      currentName: () => Promise.resolve(github.name),
      renameRepo: (remote, name) => {
        github.calls.push([remote, name]);
        github.name = name;
        return Promise.resolve();
      },
    };
    r.connections.create({ name: "github.com", kind: "github", baseUrl: "https://github.com" });
  });

  function gitOut(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }

  /** The `app` repo with one commit, registered, and optionally a task with a worktree. */
  async function appRepo({ withTask = true }: { withTask?: boolean } = {}) {
    const path = gitRepo(["app"], "git@github.com:acme/app.git");
    git(path, "config", "user.name", "Test");
    git(path, "config", "user.email", "test@example.com");
    git(path, "config", "commit.gpgsign", "false");
    writeFileSync(join(path, "README.md"), "hi\n");
    git(path, "add", "-A");
    git(path, "commit", "--quiet", "-m", "init");
    const repo = await service.add({ path });
    if (!withTask) return { path, repo, task: undefined };
    const created = r.tasks.create({ title: "t1", origin: { kind: "free-text" }, repoId: repo.id });
    const worktree = worktreePathFor(path, created.id);
    git(path, "worktree", "add", "--quiet", "-b", `task-${created.id}`, worktree);
    const task = r.tasks.update(created.id, { worktreePath: worktree, status: "needs-you" });
    return { path, repo, task };
  }

  it("moves an in-repo task's folder with the repo", async () => {
    const { path, repo } = await appRepo({ withTask: false });
    const created = r.tasks.create({
      title: "t1",
      origin: { kind: "free-text" },
      repoId: repo.id,
      inRepo: true,
    });
    const task = r.tasks.update(created.id, { worktreePath: path, status: "needs-you" });
    const { tasks } = await renamer().rename(repo.id, "shop");
    const newPath = join(root, "shop");
    expect(r.tasks.get(task.id)?.worktreePath).toBe(newPath);
    expect(tasks.map((t) => t.worktreePath)).toEqual([newPath]);
  });

  it("renames on GitHub, origin, folder and records", async () => {
    const { repo, task } = await appRepo();
    const { result, tasks } = await renamer().rename(repo.id, "shop");

    expect(github.calls).toEqual([["git@github.com:acme/app.git", "shop"]]);
    const newPath = join(root, "shop");
    const newWorktree = join(root, "shop.worktrees", task!.id);
    expect(existsSync(newPath)).toBe(true);
    expect(existsSync(newWorktree)).toBe(true);
    expect(existsSync(join(root, "app"))).toBe(false);
    expect(gitOut(newPath, "remote", "get-url", "origin")).toBe("git@github.com:acme/shop.git");
    expect(repo.connectionId).not.toBeNull();
    expect(r.repos.get(repo.id)).toMatchObject({
      path: newPath,
      name: "shop",
      remoteUrl: "git@github.com:acme/shop.git",
      remoteKey: "github.com/acme/shop",
      connectionId: repo.connectionId,
    });
    expect(r.tasks.get(task!.id)?.worktreePath).toBe(newWorktree);
    expect(tasks.map((t) => t.worktreePath)).toEqual([newWorktree]);
    expect(() => gitOut(newWorktree, "status")).not.toThrow();
    expect(result).toMatchObject({
      completed: ["github", "origin", "folder", "records"],
      skipped: [],
      failed: null,
      repo: { name: "shop" },
    });
    expect(locks.isHeld(repo.id)).toBe(false);
    expect(locks.isRenaming(repo.id)).toBe(false);
  });

  it("holds the lock while it runs", async () => {
    const { repo } = await appRepo({ withTask: false });
    let resume!: () => void;
    const waiting = new Promise<void>((done) => (resume = done));
    github.currentName = async () => {
      await waiting;
      return github.name;
    };
    const svc = renamer();
    const running = svc.rename(repo.id, "shop");
    expect(locks.isHeld(repo.id)).toBe(true);
    await expect(svc.rename(repo.id, "shop")).rejects.toThrow(RepoBusyError);
    expect(() => svc.delete(repo.id)).toThrow(RepoRenamingError);
    resume();
    expect((await running).result.failed).toBeNull();
    expect(locks.isHeld(repo.id)).toBe(false);
  });

  it("keeps the repo when something uses it mid-rename", async () => {
    const { repo } = await appRepo({ withTask: false });
    let error: unknown;
    const svc: RepoService = renamer(async (from, to) => {
      await rename(from, to);
      try {
        svc.use(repo.id);
      } catch (cause) {
        error = cause;
      }
    });
    const { result } = await svc.rename(repo.id, "shop");
    expect(error).toBeInstanceOf(StaleRepoError);
    expect((error as StaleRepoError).removed).toBe(false);
    expect(result.failed).toBeNull();
    expect(svc.get(repo.id).path).toBe(join(root, "shop"));
  });

  it("keeps a custom name", async () => {
    const { repo } = await appRepo({ withTask: false });
    service.update(repo.id, { name: "My app" });
    const { result } = await renamer().rename(repo.id, "shop");
    expect(result.repo).toMatchObject({ name: "My app", path: join(root, "shop") });
  });

  it("skips GitHub when it already has the name", async () => {
    const { repo } = await appRepo({ withTask: false });
    github.name = "shop";
    const { result } = await renamer().rename(repo.id, "shop");
    expect(github.calls).toEqual([]);
    expect(result.skipped).toEqual(["github"]);
    expect(result.failed).toBeNull();
  });

  it("refuses a busy repo and releases the lock", async () => {
    const { repo, task } = await appRepo();
    const svc = renamer();
    r.tasks.update(task!.id, { status: "running" });
    await expect(svc.rename(repo.id, "shop")).rejects.toThrow(RepoBusyError);
    r.tasks.update(task!.id, { status: "needs-you" });
    busyIds = [task!.id];
    await expect(svc.rename(repo.id, "shop")).rejects.toThrow(RepoBusyError);
    busyIds = [];
    backfilling = true;
    await expect(svc.rename(repo.id, "shop")).rejects.toThrow(RepoBusyError);
    expect(github.calls).toEqual([]);
    expect(locks.isHeld(repo.id)).toBe(false);
  });

  it("refuses an existing target folder and invalid names", async () => {
    const { repo } = await appRepo({ withTask: false });
    mkdirSync(join(root, "shop"));
    const svc = renamer();
    await expect(svc.rename(repo.id, "shop")).rejects.toThrow(InvalidRepoError);
    await expect(svc.rename(repo.id, "x.git")).rejects.toThrow(InvalidRepoError);
    expect(github.calls).toEqual([]);
    expect(locks.isHeld(repo.id)).toBe(false);
  });

  it("stops at a busy folder and resumes on retry", async () => {
    const { repo, task } = await appRepo();
    const first = await renamer(busyWorktrees).rename(repo.id, "shop");
    expect(first.result.completed).toEqual(["github", "origin"]);
    expect(first.result.failed?.step).toBe("folder");
    expect(first.result.failed?.message).toContain("in use");
    expect(existsSync(join(root, "shop"))).toBe(true);
    expect(existsSync(join(root, "app.worktrees"))).toBe(true);
    expect(r.repos.get(repo.id)?.path).toBe(repo.path);
    expect(r.tasks.get(task!.id)?.worktreePath).toBe(task!.worktreePath);
    expect(locks.isHeld(repo.id)).toBe(false);
    expect(locks.isRenaming(repo.id)).toBe(true);
    const listed = renamer()
      .list()
      .find((view) => view.id === repo.id);
    expect(listed).toMatchObject({ exists: false, renamePending: "shop" });

    const retry = await renamer().rename(repo.id, "shop");
    expect(retry.result.failed).toBeNull();
    expect(retry.result.skipped).toEqual(expect.arrayContaining(["github", "origin"]));
    expect(retry.result.completed).toEqual(expect.arrayContaining(["folder", "records"]));
    expect(github.calls).toHaveLength(1);
    const newWorktree = join(root, "shop.worktrees", task!.id);
    expect(r.tasks.get(task!.id)?.worktreePath).toBe(newWorktree);
    expect(() => gitOut(newWorktree, "status")).not.toThrow();
    expect(locks.isRenaming(repo.id)).toBe(false);
  });

  it("keeps a task-less repo after a partial failure", async () => {
    const { repo } = await appRepo({ withTask: false });
    mkdirSync(join(root, "app.worktrees"));
    const svc = renamer(busyWorktrees);
    const first = await svc.rename(repo.id, "shop");
    expect(first.result.failed?.step).toBe("folder");
    let error: unknown;
    try {
      svc.use(repo.id);
    } catch (cause) {
      error = cause;
    }
    expect(error).toBeInstanceOf(StaleRepoError);
    expect((error as StaleRepoError).removed).toBe(false);
    expect(svc.get(repo.id)).toBeDefined();
    expect((await renamer().rename(repo.id, "shop")).result.failed).toBeNull();
  });

  it("lets a missing token through and releases the lock", async () => {
    const { repo } = await appRepo({ withTask: false });
    github.currentName = () =>
      Promise.reject(new MissingCredentialError("github", "github.com", null));
    await expect(renamer().rename(repo.id, "shop")).rejects.toThrow(MissingCredentialError);
    expect(locks.isHeld(repo.id)).toBe(false);
    expect(existsSync(join(root, "app"))).toBe(true);
  });

  it("maps a cross-drive folder move to a step error", async () => {
    const { repo } = await appRepo();
    const first = await renamer(crossDrive).rename(repo.id, "shop");
    expect(first.result.failed).toMatchObject({ step: "folder" });
    expect(first.result.failed?.message).toContain("another drive");
  });

  /** Moves folders, except that `*.worktrees` lands on another volume. */
  async function crossDrive(from: string, to: string) {
    if (from.endsWith(".worktrees")) throw Object.assign(new Error("xdev"), { code: "EXDEV" });
    await rename(from, to);
  }

  describe("relocate", () => {
    it("follows a moved folder, its worktrees and in-repo tasks, keeping the repo's data", async () => {
      const { path, repo, task } = await appRepo();
      r.memories.create({ repoId: repo.id, kind: "convention", text: "Use pnpm" });
      const inRepo = r.tasks.update(
        r.tasks.create({
          title: "t2",
          origin: { kind: "free-text" },
          repoId: repo.id,
          inRepo: true,
        }).id,
        { worktreePath: path, status: "needs-you" },
      );
      locks.markPartial(repo.id, "elsewhere");
      const newPath = join(root, "moved", "shop");
      mkdirSync(join(root, "moved"));
      await rename(path, newPath);

      const { repo: moved, tasks } = await renamer().relocate(repo.id, newPath);
      const newWorktree = join(root, "moved", "shop.worktrees", task!.id);
      expect(moved).toMatchObject({
        id: repo.id,
        path: newPath,
        name: "shop",
        remoteUrl: "git@github.com:acme/app.git",
        connectionId: repo.connectionId,
      });
      expect(repo.connectionId).not.toBeNull();
      expect(existsSync(join(root, "app.worktrees"))).toBe(false);
      expect(r.tasks.get(task!.id)?.worktreePath).toBe(newWorktree);
      expect(r.tasks.get(inRepo.id)?.worktreePath).toBe(newPath);
      expect(tasks.map((t) => t.id).sort()).toEqual([task!.id, inRepo.id].sort());
      expect(() => gitOut(newWorktree, "status")).not.toThrow();
      expect(r.memories.listByRepo(repo.id).map((m) => m.text)).toContain("Use pnpm");
      expect(locks.isHeld(repo.id)).toBe(false);
      expect(locks.isRenaming(repo.id)).toBe(false);
      expect(locks.pendingName(repo.id)).toBeNull();
    });

    it("keeps a custom name and skips worktrees the user already moved", async () => {
      const { path, repo, task } = await appRepo();
      service.update(repo.id, { name: "My app" });
      const newPath = join(root, "shop");
      await rename(path, newPath);
      await rename(join(root, "app.worktrees"), join(root, "shop.worktrees"));
      const calls: string[] = [];
      const { repo: moved } = await renamer(async (from, to) => {
        calls.push(from);
        await rename(from, to);
      }).relocate(repo.id, newPath);
      expect(calls).toEqual([]);
      expect(moved.name).toBe("My app");
      const newWorktree = join(root, "shop.worktrees", task!.id);
      expect(r.tasks.get(task!.id)?.worktreePath).toBe(newWorktree);
      expect(() => gitOut(newWorktree, "status")).not.toThrow();
    });

    it("refuses a cross-drive worktrees move without touching records, then succeeds after a manual move", async () => {
      const { path, repo, task } = await appRepo();
      const newPath = join(root, "shop");
      await rename(path, newPath);
      const error = await renamer(crossDrive)
        .relocate(repo.id, newPath)
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(RepoRenameStepError);
      expect((error as Error).message).toContain("another drive");
      expect(r.repos.get(repo.id)?.path).toBe(path);
      expect(r.tasks.get(task!.id)?.worktreePath).toBe(task!.worktreePath);
      expect(locks.isHeld(repo.id)).toBe(false);

      await rename(join(root, "app.worktrees"), join(root, "shop.worktrees"));
      const { repo: moved } = await renamer(crossDrive).relocate(repo.id, newPath);
      expect(moved.path).toBe(newPath);
      expect(r.tasks.get(task!.id)?.worktreePath).toBe(join(root, "shop.worktrees", task!.id));
    });

    it("refuses paths that aren't this repo's new home", async () => {
      const { path, repo } = await appRepo({ withTask: false });
      const svc = renamer();
      const other = await service.add({ path: gitRepo(["other"]) });
      const otherOrigin = gitRepo(["fork"], "git@github.com:someone/else.git");
      const plain = join(root, "plain");
      mkdirSync(plain);

      // The old folder is still there.
      await expect(svc.relocate(repo.id, otherOrigin)).rejects.toThrow(/still exists/);
      await expect(svc.relocate(repo.id, path)).rejects.toThrow(/Already at that path/);

      const newPath = join(root, "shop");
      git(path, "worktree", "add", "--quiet", "-b", "side", join(root, "side"));
      await rename(path, newPath);
      git(newPath, "worktree", "repair");
      await expect(svc.relocate(repo.id, plain)).rejects.toThrow(/not the root of a git repo/);
      await expect(svc.relocate(repo.id, join(root, "side"))).rejects.toThrow(/git worktree/);
      await expect(svc.relocate(repo.id, other.path)).rejects.toThrow(/already registered/);
      await expect(svc.relocate(repo.id, otherOrigin)).rejects.toThrow(
        /has origin git@github.com:someone\/else.git/,
      );
      await expect(svc.relocate(repo.id, "relative/path")).rejects.toThrow(InvalidRepoError);

      mkdirSync(join(root, "app.worktrees"));
      mkdirSync(join(root, "shop.worktrees"));
      await expect(svc.relocate(repo.id, newPath)).rejects.toThrow(/already exists/);
      expect(r.repos.get(repo.id)?.path).toBe(path);
      expect(locks.isHeld(repo.id)).toBe(false);
    });

    it("refuses while a task runs or the repo is being renamed", async () => {
      const { path, repo, task } = await appRepo();
      const newPath = join(root, "shop");
      await rename(path, newPath);
      const svc = renamer();
      r.tasks.update(task!.id, { status: "running" });
      await expect(svc.relocate(repo.id, newPath)).rejects.toThrow(RepoBusyError);
      r.tasks.update(task!.id, { status: "needs-you" });
      const release = locks.hold(repo.id, repo.name);
      await expect(svc.relocate(repo.id, newPath)).rejects.toThrow(RepoBusyError);
      release();
      expect((await svc.relocate(repo.id, newPath)).repo.path).toBe(newPath);
    });
  });
});

describe("committing from the Code view", () => {
  /** A repo on `main` with one commit, registered with the service. */
  async function committedRepo(): Promise<{ path: string; id: string }> {
    const path = join(root, "app");
    copySeedRepo(path);
    const repo = await service.add({ path });
    return { path, id: repo.id };
  }

  function out(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  }

  /** A service over the same registry, with the given options. */
  function serviceWith(
    options: Omit<RepoServiceOptions, "repos" | "connections"> = {},
  ): RepoService {
    const tokens = createConnectionTokens({
      store: createMemorySecretStore(),
      connections: r.connections,
      env: {},
    });
    const connections = createConnectionService({ connections: r.connections, tokens });
    return createRepoService({ repos: r.repos, connections, ...options });
  }

  it("commits every change, tracked and untracked, and returns the new head", async () => {
    const { path, id } = await committedRepo();
    writeFileSync(join(path, "README.md"), "changed\n");
    writeFileSync(join(path, "new.txt"), "new\n");

    const result = await service.commit(id, "add stuff", "main");
    expect(result).toEqual({ sha: out(path, "rev-parse", "HEAD"), branch: "main" });
    expect(out(path, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "README.md",
      "new.txt",
    ]);
    expect(out(path, "status", "--porcelain")).toBe("");
  });

  it("prefixes a message without a type with chore: and keeps a typed one", async () => {
    const { path, id } = await committedRepo();
    writeFileSync(join(path, "a.txt"), "a\n");
    await service.commit(id, "fix it", "main");
    expect(out(path, "log", "-1", "--format=%s")).toBe("chore: fix it");

    writeFileSync(join(path, "b.txt"), "b\n");
    await service.commit(id, "feat: x", "main");
    expect(out(path, "log", "-1", "--format=%s")).toBe("feat: x");
  });

  it("refuses a commit with nothing to commit", async () => {
    const { id } = await committedRepo();
    await expect(service.commit(id, "fix it", "main")).rejects.toThrow(InvalidRepoError);
  });

  it("reports a rejecting pre-commit hook as a commit error and commits nothing", async () => {
    const { path, id } = await committedRepo();
    const head = out(path, "rev-parse", "HEAD");
    writeFileSync(join(path, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho nope >&2\nexit 1\n", {
      mode: 0o755,
    });
    writeFileSync(join(path, "README.md"), "changed\n");

    await expect(service.commit(id, "fix it", "main")).rejects.toThrow(RepoCommitError);
    expect(out(path, "rev-parse", "HEAD")).toBe(head);
  });

  it("reports a repo whose folder is gone as stale", async () => {
    const { path, id } = await committedRepo();
    rmSync(path, { recursive: true, force: true });
    await expect(service.commit(id, "fix it", "main")).rejects.toThrow(StaleRepoError);
  });

  it("refuses when the checkout is on another branch than the one the user saw", async () => {
    const { path, id } = await committedRepo();
    const head = out(path, "rev-parse", "HEAD");
    writeFileSync(join(path, "README.md"), "changed\n");

    await expect(service.commit(id, "fix it", "feature")).rejects.toThrow(RepoCommitError);
    expect(out(path, "rev-parse", "HEAD")).toBe(head);
  });

  it("checks the branch under the repo lock, so a switch made while it is held is refused", async () => {
    const { path, id } = await committedRepo();
    const claims = createInRepoClaims();
    const locked = serviceWith({ withRepoLock: claims.withRepoLock });
    const head = out(path, "rev-parse", "HEAD");
    let release!: () => void;
    const holding = claims.withRepoLock(
      id,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    writeFileSync(join(path, "README.md"), "changed\n");

    const outcome = locked.commit(id, "fix it", "main").then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(out(path, "rev-parse", "HEAD")).toBe(head);

    git(path, "switch", "-c", "other");
    release();
    await holding;

    expect(await outcome).toBeInstanceOf(RepoCommitError);
    expect(out(path, "rev-parse", "refs/heads/other")).toBe(head);
  });

  it("reports the in-repo task from inRepoTask in the tree, and none by default", async () => {
    const { id } = await committedRepo();
    expect((await service.codeTree(id)).activeInRepoTask).toBeNull();

    const withTask = serviceWith({ inRepoTask: () => ({ id: "t1", title: "T" }) });
    expect(await withTask.codeTree(id)).toMatchObject({
      branch: "main",
      activeInRepoTask: { id: "t1", title: "T" },
    });
  });

  it("still commits while an in-repo task holds the folder", async () => {
    const { path, id } = await committedRepo();
    const withTask = serviceWith({ inRepoTask: () => ({ id: "t1", title: "T" }) });
    writeFileSync(join(path, "README.md"), "changed\n");

    expect(await withTask.commit(id, "fix it", "main")).toEqual({
      sha: out(path, "rev-parse", "HEAD"),
      branch: "main",
    });
  });
});
