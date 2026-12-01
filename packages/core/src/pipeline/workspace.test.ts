import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Repo, Task } from "@blackwall/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copySeedRepo } from "../testing/index.js";
import {
  GitError,
  createGitService,
  type CreateWorktreeInput,
  type GitService,
  type RemoveWorktreeInput,
} from "../git/service.js";
import { archivedRefFor, worktreePathFor } from "../git/branches.js";
import {
  WorkspaceArchiveError,
  createInRepoClaims,
  createPrHeadSync,
  createWorkspaceArchiver,
  createWorkspacePreparer,
  createWorkspaceRemover,
  createWorkspaceSyncer,
  inRepoHolder,
  type InRepoClaims,
  type WorkspaceArchiverOptions,
} from "./workspace.js";

const repo = { id: "r1", path: "/code/app", name: "app", defaultBranch: "main" } as Repo;

function preparer(
  baseBranchFor?: (task: Task) => Promise<string | undefined>,
  forRepo: Repo = repo,
) {
  const createWorktree = vi.fn(async (input: CreateWorktreeInput) => ({
    path: input.worktreePath,
    branch: input.branch,
    baseSha: "abc",
  }));
  const prepare = createWorkspacePreparer({
    git: { createWorktree, switchBranch: vi.fn(), branchCheckedOutElsewhere: async () => false },
    repos: { get: (id) => (id === forRepo.id ? forRepo : undefined) },
    tasks: { list: () => [] },
    claims: createInRepoClaims(),
    ...(baseBranchFor ? { baseBranchFor } : {}),
  });
  return { prepare, createWorktree };
}

const task = (patch: Partial<Task>) =>
  ({
    id: "t1",
    repoId: "r1",
    branch: null,
    baseBranch: null,
    localBranch: null,
    worktreePath: null,
    worktreeRemovedAt: null,
    ...patch,
  }) as Task;

describe("createWorkspacePreparer", () => {
  it("creates agent/<task-id> next to the repo for free-text tasks", async () => {
    const { prepare, createWorktree } = preparer();
    const ws = await prepare(task({ origin: { kind: "free-text" } }));
    expect(ws).toEqual({
      branch: "agent/t1",
      worktreePath: worktreePathFor("/code/app", "t1"),
      baseBranch: null,
    });
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branch: "agent/t1", checkout: { kind: "new", base: "main" } }),
    );
  });

  it("forks new branches from the repo's default branch", async () => {
    const { prepare, createWorktree } = preparer(undefined, { ...repo, defaultBranch: "develop" });
    const origins: Task["origin"][] = [
      { kind: "free-text" },
      { kind: "jira-issue", key: "ABC-1", connectionId: null },
      {
        kind: "github-issue",
        url: "https://github.com/acme/app/issues/7",
        owner: "acme",
        repo: "app",
        number: 7,
        connectionId: null,
      },
    ];
    for (const origin of origins) {
      await prepare(task({ origin, branch: "feature/x" }));
      expect(createWorktree).toHaveBeenLastCalledWith(
        expect.objectContaining({ checkout: { kind: "new", base: "develop" } }),
      );
    }
  });

  it("checks out the PR head branch and refuses an unknown branch", async () => {
    const { prepare, createWorktree } = preparer();
    const origin = {
      kind: "github-pr" as const,
      url: "https://github.com/acme/app/pull/7",
      owner: "acme",
      repo: "app",
      number: 7,
      connectionId: null,
    };
    const ws = await prepare(task({ origin, branch: "fix-login" }));
    // Its own local branch, tracking the PR head on origin.
    expect(ws).toMatchObject({ branch: "fix-login", localBranch: "fix-login--t1" });
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: "fix-login--t1",
        checkout: { kind: "existing", fetch: true, remoteBranch: "fix-login" },
      }),
    );
    await expect(prepare(task({ origin }))).rejects.toThrow(/branch is not known/);
  });

  const prOrigin = {
    kind: "github-pr" as const,
    url: "https://github.com/acme/app/pull/7",
    owner: "acme",
    repo: "app",
    number: 7,
    connectionId: null,
  };

  it("fetches and records a PR task's base branch from baseBranchFor", async () => {
    const baseBranchFor = vi.fn(async () => "feature/a");
    const { prepare, createWorktree } = preparer(baseBranchFor);
    const ws = await prepare(task({ origin: prOrigin, branch: "feature/b" }));
    expect(ws).toEqual({
      branch: "feature/b",
      localBranch: "feature/b--t1",
      worktreePath: worktreePathFor("/code/app", "t1"),
      baseBranch: "feature/a",
    });
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: "feature/b--t1",
        checkout: { kind: "existing", fetch: true, remoteBranch: "feature/b", base: "feature/a" },
      }),
    );
  });

  it("leaves the base out when baseBranchFor does not know it", async () => {
    const { prepare, createWorktree } = preparer(async () => undefined);
    const ws = await prepare(task({ origin: prOrigin, branch: "feature/b" }));
    expect(ws.baseBranch).toBeNull();
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        checkout: { kind: "existing", fetch: true, remoteBranch: "feature/b" },
      }),
    );
  });

  it("keeps a PR task's local branch once it has one", async () => {
    const { prepare, createWorktree } = preparer();
    const ws = await prepare(
      task({ origin: prOrigin, branch: "feature/b", localBranch: "feature/b--older" }),
    );
    expect(ws.localBranch).toBe("feature/b--older");
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branch: "feature/b--older" }),
    );
  });

  it("gives two tasks on one PR their own local branches", async () => {
    const { prepare } = preparer();
    const a = await prepare(task({ id: "aaaaaaaa-1", origin: prOrigin, branch: "feature/b" }));
    const b = await prepare(task({ id: "bbbbbbbb-2", origin: prOrigin, branch: "feature/b" }));
    expect([a.localBranch, b.localBranch]).toEqual(["feature/b--aaaaaaaa", "feature/b--bbbbbbbb"]);
    expect(a.worktreePath).not.toBe(b.worktreePath);
  });

  it("does not ask baseBranchFor again when the PR task has a base branch", async () => {
    const baseBranchFor = vi.fn(async () => "main");
    const { prepare, createWorktree } = preparer(baseBranchFor);
    const ws = await prepare(
      task({ origin: prOrigin, branch: "feature/b", baseBranch: "feature/a" }),
    );
    expect(ws.baseBranch).toBe("feature/a");
    expect(baseBranchFor).not.toHaveBeenCalled();
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        checkout: { kind: "existing", fetch: true, remoteBranch: "feature/b", base: "feature/a" },
      }),
    );
  });

  it("never asks baseBranchFor for free-text, Jira or issue tasks", async () => {
    const baseBranchFor = vi.fn(async () => "main");
    const { prepare } = preparer(baseBranchFor);
    const origins: Task["origin"][] = [
      { kind: "free-text" },
      { kind: "jira-issue", key: "ABC-1", connectionId: null },
      { ...prOrigin, kind: "github-issue", url: "https://github.com/acme/app/issues/7" },
    ];
    for (const origin of origins) {
      const ws = await prepare(task({ origin, branch: "feature/x" }));
      expect(ws.baseBranch).toBeNull();
    }
    expect(baseBranchFor).not.toHaveBeenCalled();
  });

  it("asks branchFor for a Jira task's new branch", async () => {
    const createWorktree = vi.fn(async (input: CreateWorktreeInput) => ({
      path: input.worktreePath,
      branch: input.branch,
      baseSha: "abc",
    }));
    const branchFor = vi.fn(async () => "feature/abc-1-export");
    const prepare = createWorkspacePreparer({
      git: { createWorktree, switchBranch: vi.fn(), branchCheckedOutElsewhere: async () => false },
      repos: { get: () => repo },
      tasks: { list: () => [] },
      claims: createInRepoClaims(),
      branchFor,
    });
    const ws = await prepare(
      task({ origin: { kind: "jira-issue", key: "ABC-1", connectionId: null } }),
    );
    expect(ws.branch).toBe("feature/abc-1-export");
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: "feature/abc-1-export",
        checkout: { kind: "new", base: "main" },
      }),
    );
  });

  it("asks branchFor for a GitHub issue task's new branch", async () => {
    const createWorktree = vi.fn(async (input: CreateWorktreeInput) => ({
      path: input.worktreePath,
      branch: input.branch,
      baseSha: "abc",
    }));
    const branchFor = vi.fn(async () => "fix/7-export-drops-a-row");
    const prepare = createWorkspacePreparer({
      git: { createWorktree, switchBranch: vi.fn(), branchCheckedOutElsewhere: async () => false },
      repos: { get: () => repo },
      tasks: { list: () => [] },
      claims: createInRepoClaims(),
      branchFor,
    });
    const origin = {
      kind: "github-issue" as const,
      url: "https://github.com/acme/app/issues/7",
      owner: "acme",
      repo: "app",
      number: 7,
      connectionId: null,
    };
    const ws = await prepare(task({ origin }));
    expect(ws.branch).toBe("fix/7-export-drops-a-row");
    expect(createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: "fix/7-export-drops-a-row",
        checkout: { kind: "new", base: "main" },
      }),
    );
  });

  describe("several tasks on one issue", () => {
    const jira = { kind: "jira-issue" as const, key: "ABC-1", connectionId: null };

    function shared({
      listed = [],
      elsewhere = async () => false,
    }: {
      listed?: Task[];
      elsewhere?: GitService["branchCheckedOutElsewhere"];
    } = {}) {
      const createWorktree = vi.fn(async (input: CreateWorktreeInput) => ({
        path: input.worktreePath,
        branch: input.branch,
        baseSha: "abc",
      }));
      const branchCheckedOutElsewhere = vi.fn(elsewhere);
      const prepare = createWorkspacePreparer({
        git: { createWorktree, switchBranch: vi.fn(), branchCheckedOutElsewhere },
        repos: { get: () => repo },
        tasks: { list: () => listed },
        claims: createInRepoClaims(),
        branchFor: async () => "feature/X",
      });
      return { prepare, createWorktree, branchCheckedOutElsewhere, listed };
    }

    it("suffixes the branch when the usual one is checked out in another worktree", async () => {
      const { prepare, createWorktree, branchCheckedOutElsewhere } = shared({
        elsewhere: async (_repo, branch) => branch === "feature/X",
      });
      const ws = await prepare(task({ id: "aaaaaaaa-1", origin: jira }));
      expect(ws).toEqual({
        branch: "feature/X--aaaaaaaa",
        worktreePath: worktreePathFor("/code/app", "aaaaaaaa-1"),
        baseBranch: null,
      });
      expect(ws.localBranch).toBeUndefined();
      expect(branchCheckedOutElsewhere).toHaveBeenCalledWith(
        "/code/app",
        "feature/X",
        worktreePathFor("/code/app", "aaaaaaaa-1"),
      );
      expect(createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({
          branch: "feature/X--aaaaaaaa",
          checkout: { kind: "new", base: "main" },
        }),
      );
    });

    it("keeps the usual branch when it is free", async () => {
      const { prepare } = shared();
      expect((await prepare(task({ id: "aaaaaaaa-1", origin: jira }))).branch).toBe("feature/X");
    });

    it("suffixes the branch when another task of the repo has it, even without a worktree", async () => {
      const { prepare } = shared({
        listed: [task({ id: "older", origin: jira, branch: "feature/X", worktreePath: null })],
      });
      expect((await prepare(task({ id: "aaaaaaaa-1", origin: jira }))).branch).toBe(
        "feature/X--aaaaaaaa",
      );
    });

    it("ignores a task of another repo with the same branch", async () => {
      const { prepare } = shared({
        listed: [task({ id: "older", repoId: "r2", origin: jira, branch: "feature/X" })],
      });
      expect((await prepare(task({ id: "aaaaaaaa-1", origin: jira }))).branch).toBe("feature/X");
    });

    it("never suffixes a task that already has its branch", async () => {
      const { prepare, branchCheckedOutElsewhere } = shared({
        listed: [task({ id: "older", origin: jira, branch: "feature/X" })],
        elsewhere: async () => true,
      });
      const ws = await prepare(task({ id: "aaaaaaaa-1", origin: jira, branch: "feature/X" }));
      expect(ws.branch).toBe("feature/X");
      expect(branchCheckedOutElsewhere).not.toHaveBeenCalled();
    });

    it("gives two parallel prepares on one issue different branches", async () => {
      // Worktrees as git would list them: created inside the repo lock.
      const checkedOut = new Map<string, string>();
      const { prepare, createWorktree } = shared({
        elsewhere: async (_repo, branch, path) =>
          [...checkedOut].some(([p, b]) => b === branch && p !== path),
      });
      createWorktree.mockImplementation(async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        checkedOut.set(input.worktreePath, input.branch);
        return { path: input.worktreePath, branch: input.branch, baseSha: "abc" };
      });
      const [a, b] = await Promise.all([
        prepare(task({ id: "aaaaaaaa-1", origin: jira })),
        prepare(task({ id: "bbbbbbbb-2", origin: jira })),
      ]);
      expect([a.branch, b.branch]).toEqual(["feature/X", "feature/X--bbbbbbbb"]);
    });
  });
});

describe("createPrHeadSync", () => {
  function prHead(forRepo: Repo = repo) {
    const fetchBranch = vi.fn<GitService["fetchBranch"]>(async () => "sha-remote");
    const moveBranchTo = vi.fn<GitService["moveBranchTo"]>(async () => true);
    const sync = createPrHeadSync({
      git: { fetchBranch, moveBranchTo },
      repos: { get: (id) => (id === forRepo.id ? forRepo : undefined) },
    });
    return { sync, fetchBranch, moveBranchTo };
  }

  const origin = {
    kind: "github-pr" as const,
    url: "https://github.com/acme/app/pull/7",
    owner: "acme",
    repo: "app",
    number: 7,
    connectionId: null,
  };
  const pr = task({ origin, branch: "feature/pr", worktreePath: "/wt/pr" });

  it("fetches and moves the PR branch in its worktree, naming the repo's default branch", async () => {
    const { sync, fetchBranch, moveBranchTo } = prHead({ ...repo, defaultBranch: "develop" });
    await expect(sync.fetch(pr)).resolves.toBe("sha-remote");
    expect(fetchBranch).toHaveBeenCalledWith("/wt/pr", "feature/pr");

    await expect(sync.moveTo(pr, "sha-remote", "sha-local")).resolves.toBe(true);
    expect(moveBranchTo).toHaveBeenCalledWith(
      "/wt/pr",
      "feature/pr",
      "sha-remote",
      "sha-local",
      "develop",
    );
  });

  it("fetches the PR head and moves the task's own local branch", async () => {
    const { sync, fetchBranch, moveBranchTo } = prHead();
    const own = { ...pr, localBranch: "feature/pr--t1" };
    await sync.fetch(own);
    expect(fetchBranch).toHaveBeenCalledWith("/wt/pr", "feature/pr");
    await sync.moveTo(own, "sha-remote", "sha-local");
    expect(moveBranchTo).toHaveBeenCalledWith(
      "/wt/pr",
      "feature/pr--t1",
      "sha-remote",
      "sha-local",
      "main",
    );
  });

  it("fetches in the repo once archiving removed the worktree, even with a leftover", async () => {
    const { sync, fetchBranch } = prHead();
    const removed = { worktreeRemovedAt: new Date() };
    await sync.fetch({ ...pr, ...removed, worktreePath: null });
    expect(fetchBranch).toHaveBeenLastCalledWith("/code/app", "feature/pr");
    await sync.fetch({ ...pr, ...removed });
    expect(fetchBranch).toHaveBeenLastCalledWith("/code/app", "feature/pr");
  });
});

describe("createWorkspaceRemover", () => {
  function remover(forRepo: Repo = repo) {
    const removeWorktree = vi.fn<(input: RemoveWorktreeInput) => Promise<void>>(
      async () => undefined,
    );
    const remove = createWorkspaceRemover({
      git: { removeWorktree, leaveBranch: vi.fn() },
      repos: { get: (id) => (id === forRepo.id ? forRepo : undefined) },
      claims: createInRepoClaims(),
    });
    return { remove, removeWorktree };
  }

  it("removes the worktree and deletes the task's own branch", async () => {
    const { remove, removeWorktree } = remover();
    await remove(task({ origin: { kind: "free-text" }, branch: "agent/t1", worktreePath: "/wt" }));
    expect(removeWorktree).toHaveBeenCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      deleteBranch: "agent/t1",
      mainBranch: "main",
    });
  });

  it("names the repo's default branch so it is never deleted", async () => {
    const { remove, removeWorktree } = remover({ ...repo, defaultBranch: "develop" });
    await remove(task({ origin: { kind: "free-text" }, branch: "agent/t1", worktreePath: "/wt" }));
    expect(removeWorktree).toHaveBeenCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      deleteBranch: "agent/t1",
      mainBranch: "develop",
    });
  });

  it("keeps a PR task's existing branch", async () => {
    const { remove, removeWorktree } = remover();
    const origin = {
      kind: "github-pr" as const,
      url: "https://github.com/acme/app/pull/7",
      owner: "acme",
      repo: "app",
      number: 7,
      connectionId: null,
    };
    await remove(task({ origin, branch: "fix-login", worktreePath: "/wt" }));
    expect(removeWorktree).toHaveBeenCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      mainBranch: "main",
    });
  });

  it("deletes a PR task's own local branch unless asked to keep it", async () => {
    const { remove, removeWorktree } = remover();
    const origin = {
      kind: "github-pr" as const,
      url: "https://github.com/acme/app/pull/7",
      owner: "acme",
      repo: "app",
      number: 7,
      connectionId: null,
    };
    const pr = task({
      origin,
      branch: "fix-login",
      localBranch: "fix-login--t1",
      worktreePath: "/wt",
    });
    await remove(pr);
    expect(removeWorktree).toHaveBeenLastCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      deleteBranch: "fix-login--t1",
      mainBranch: "main",
    });
    await remove(pr, { keepBranch: true });
    expect(removeWorktree).toHaveBeenLastCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      mainBranch: "main",
    });
  });

  it("deletes an issue task's suffixed branch and leaves the usual one", async () => {
    const { remove, removeWorktree } = remover();
    await remove(
      task({
        origin: { kind: "jira-issue", key: "ABC-1", connectionId: null },
        branch: "feature/X--t1",
        worktreePath: "/wt",
      }),
    );
    expect(removeWorktree).toHaveBeenCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      deleteBranch: "feature/X--t1",
      mainBranch: "main",
    });
  });

  it("keeps the branch when asked to", async () => {
    const { remove, removeWorktree } = remover();
    await remove(task({ origin: { kind: "free-text" }, branch: "agent/t1", worktreePath: "/wt" }), {
      keepBranch: true,
    });
    expect(removeWorktree).toHaveBeenCalledWith({
      repoPath: "/code/app",
      worktreePath: "/wt",
      mainBranch: "main",
    });
  });
});

describe("in-repo tasks", () => {
  const inRepo = (patch: Partial<Task>) =>
    task({
      origin: { kind: "free-text" },
      title: "Fix login",
      inRepo: true,
      status: "running",
      ...patch,
    });

  function setup(listed: Task[] = []) {
    const tasks = [...listed];
    const claims = createInRepoClaims();
    const createWorktree = vi.fn<GitService["createWorktree"]>();
    const switchBranch = vi.fn<GitService["switchBranch"]>(async (input) => ({
      path: input.repoPath,
      branch: input.branch,
      baseSha: "abc",
    }));
    const leaveBranch = vi.fn<GitService["leaveBranch"]>(async () => undefined);
    const removeWorktree = vi.fn<GitService["removeWorktree"]>(async () => undefined);
    const repos = { get: (id: string) => (id === repo.id ? repo : undefined) };
    const prepare = createWorkspacePreparer({
      git: { createWorktree, switchBranch, branchCheckedOutElsewhere: async () => false },
      repos,
      tasks: { list: () => tasks },
      claims,
    });
    const remove = createWorkspaceRemover({ git: { removeWorktree, leaveBranch }, repos, claims });
    return { tasks, claims, prepare, remove, createWorktree, switchBranch, leaveBranch };
  }

  it("checks the branch out in the repo's folder instead of a worktree", async () => {
    const { prepare, createWorktree, switchBranch } = setup();
    expect(await prepare(inRepo({}))).toEqual({
      branch: "agent/t1",
      worktreePath: "/code/app",
      baseBranch: null,
    });
    expect(switchBranch).toHaveBeenCalledWith({
      repoPath: "/code/app",
      branch: "agent/t1",
      base: "main",
    });
    expect(createWorktree).not.toHaveBeenCalled();
  });

  it("refuses while another active in-repo task holds the folder, naming it", async () => {
    const other = inRepo({ id: "t0", title: "Other work", worktreePath: "/code/app" });
    const { prepare, switchBranch } = setup([other]);
    await expect(prepare(inRepo({}))).rejects.toThrow(
      "The repo folder is in use by task Other work (t0); finish or delete it first",
    );
    expect(switchBranch).not.toHaveBeenCalled();
  });

  it("ignores done tasks, other repos, worktree tasks and the task itself", async () => {
    const { prepare, switchBranch } = setup([
      inRepo({ id: "t0", worktreePath: "/code/app", status: "done" }),
      inRepo({ id: "t2", repoId: "r2", worktreePath: "/code/other" }),
      task({ id: "t3", inRepo: false, worktreePath: "/wt", status: "running" }),
      inRepo({ worktreePath: "/code/app" }),
    ]);
    await prepare(inRepo({ worktreePath: "/code/app" }));
    expect(switchBranch).toHaveBeenCalledOnce();
  });

  it("lets only one of two tasks starting at once take the folder", async () => {
    const first = inRepo({ id: "t1" });
    const second = inRepo({ id: "t2" });
    const { prepare, switchBranch } = setup([first, second]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    switchBranch.mockImplementation(async (input) => {
      await gate;
      return { path: input.repoPath, branch: input.branch, baseSha: "abc" };
    });

    const both = [prepare(first), prepare(second)];
    release();
    const [a, b] = await Promise.allSettled(both);

    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("rejected");
    expect((b as PromiseRejectedResult).reason.message).toContain("Fix login (t1)");
    expect(switchBranch).toHaveBeenCalledOnce();
  });

  it("lets the next task in once the holder is done or removed", async () => {
    const first = inRepo({ id: "t1", branch: "agent/t1" });
    const second = inRepo({ id: "t2" });
    const { tasks, prepare, remove } = setup([first, second]);
    await prepare(first);
    await expect(prepare(second)).rejects.toThrow("in use");

    tasks[0] = { ...first, status: "done", worktreePath: "/code/app" };
    await prepare(second);

    // Removed instead: the claim goes with it.
    const third = inRepo({ id: "t3" });
    tasks.push(third);
    await expect(prepare(third)).rejects.toThrow("(t2)");
    tasks.splice(1, 1);
    await remove({ ...second, branch: "agent/t2", worktreePath: "/code/app" });
    await prepare(third);
  });

  it("releases the claim when switching the branch fails", async () => {
    const first = inRepo({ id: "t1" });
    const second = inRepo({ id: "t2" });
    const { prepare, switchBranch } = setup([first, second]);
    switchBranch.mockRejectedValueOnce(new Error("dirty"));
    await expect(prepare(first)).rejects.toThrow("dirty");
    await prepare(second);
  });

  it("prepares the claim holder again on resume", async () => {
    const { prepare, switchBranch } = setup();
    await prepare(inRepo({}));
    await prepare(inRepo({ branch: "agent/t1", worktreePath: "/code/app" }));
    expect(switchBranch).toHaveBeenCalledTimes(2);
  });

  it("leaves the branch instead of removing a worktree, deleting it only when it is the task's own", async () => {
    const { remove, leaveBranch } = setup();
    const done = inRepo({ branch: "agent/t1", worktreePath: "/code/app" });
    await remove(done);
    expect(leaveBranch).toHaveBeenLastCalledWith({
      repoPath: "/code/app",
      branch: "agent/t1",
      to: "main",
      deleteBranch: "agent/t1",
      mainBranch: "main",
    });
    await remove(done, { keepBranch: true });
    expect(leaveBranch).toHaveBeenLastCalledWith({
      repoPath: "/code/app",
      branch: "agent/t1",
      to: "main",
      mainBranch: "main",
    });
  });

  it("never removes the repo's folder", async () => {
    const { remove, leaveBranch } = setup();
    const removeWorktree = vi.fn<GitService["removeWorktree"]>();
    const own = createWorkspaceRemover({
      git: { removeWorktree, leaveBranch },
      repos: { get: () => repo },
      claims: createInRepoClaims(),
    });
    await own(inRepo({ branch: "agent/t1", worktreePath: "/code/app" }));
    await remove(inRepo({ branch: "agent/t1", worktreePath: "/code/app" }));
    expect(removeWorktree).not.toHaveBeenCalled();
  });
});

describe("createWorkspaceSyncer", () => {
  const develop = { ...repo, defaultBranch: "develop" };

  function syncer(remote: string | null = "git@github.com:acme/app.git") {
    const remoteUrl = vi.fn(async () => remote);
    const fetchDefault = vi.fn(async () => undefined);
    const fastForwardTo = vi.fn(async () => ({ sha: "abc", onto: "origin/develop" }));
    const sync = createWorkspaceSyncer({
      git: { remoteUrl, fetchDefault, fastForwardTo },
      repos: { get: (id) => (id === develop.id ? develop : undefined) },
    });
    return { sync, remoteUrl, fetchDefault, fastForwardTo };
  }

  const started = (origin: Task["origin"]) =>
    task({ origin, branch: "feature/x", worktreePath: "/wt/app" });

  it("fetches the default branch, then fast-forwards free-text, Jira and GitHub issue tasks", async () => {
    const origins: Task["origin"][] = [
      { kind: "free-text" },
      { kind: "jira-issue", key: "ABC-1", connectionId: null },
      {
        kind: "github-issue",
        url: "https://github.com/acme/app/issues/7",
        owner: "acme",
        repo: "app",
        number: 7,
        connectionId: null,
      },
    ];
    for (const origin of origins) {
      const { sync, fetchDefault, fastForwardTo } = syncer();
      await expect(sync(started(origin))).resolves.toEqual({
        fetchError: null,
        fastForward: { sha: "abc", onto: "origin/develop" },
      });
      expect(fetchDefault).toHaveBeenCalledWith("/wt/app", "develop");
      expect(fastForwardTo).toHaveBeenCalledWith("/wt/app", "feature/x", "develop");
      expect(fetchDefault.mock.invocationCallOrder[0]).toBeLessThan(
        fastForwardTo.mock.invocationCallOrder[0]!,
      );
    }
  });

  it("skips the fetch without a remote", async () => {
    const { sync, fetchDefault, fastForwardTo } = syncer(null);
    await sync(started({ kind: "free-text" }));
    expect(fetchDefault).not.toHaveBeenCalled();
    expect(fastForwardTo).toHaveBeenCalled();
  });

  it("reports a failed fetch and still fast-forwards", async () => {
    const { sync, fetchDefault, fastForwardTo } = syncer();
    fetchDefault.mockRejectedValue(new GitError(["fetch"], "fatal: unable to access", 128));
    const result = await sync(started({ kind: "free-text" }));
    expect(result?.fetchError).toEqual(expect.any(String));
    expect(result?.fetchError).not.toBe("");
    expect(fastForwardTo).toHaveBeenCalled();
  });

  it("never moves PR branches or tasks without a worktree", async () => {
    const { sync, remoteUrl, fastForwardTo } = syncer();
    const pr = {
      kind: "github-pr" as const,
      url: "https://github.com/acme/app/pull/7",
      owner: "acme",
      repo: "app",
      number: 7,
      connectionId: null,
    };
    await expect(sync(started(pr))).resolves.toBeNull();
    await expect(sync(task({ origin: { kind: "free-text" } }))).resolves.toBeNull();
    expect(remoteUrl).not.toHaveBeenCalled();
    expect(fastForwardTo).not.toHaveBeenCalled();
  });
});

describe("createWorkspaceArchiver", () => {
  let root: string;
  let repoPath: string;
  let gitRepo: Repo;
  const service = createGitService();

  function sh(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  }

  function refOf(ref: string): string | null {
    try {
      return sh(repoPath, "rev-parse", "--verify", "--quiet", ref);
    } catch {
      return null;
    }
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "blackwall-archive-")));
    repoPath = join(root, "app");
    copySeedRepo(repoPath);
    gitRepo = { ...repo, path: repoPath };
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function archiver(git: WorkspaceArchiverOptions["git"] = service) {
    return createWorkspaceArchiver({
      git,
      repos: { get: (id) => (id === gitRepo.id ? gitRepo : undefined) },
      claims: createInRepoClaims(),
    });
  }

  /** A free-text task with a worktree on `agent/<id>` holding one commit of its own. */
  async function started(id: string, patch: Partial<Task> = {}): Promise<Task> {
    const worktreePath = worktreePathFor(repoPath, id);
    const branch = patch.branch ?? `agent/${id}`;
    await service.createWorktree({
      repoPath,
      worktreePath,
      branch,
      checkout: { kind: "new", base: "main" },
    });
    writeFileSync(join(worktreePath, `${id}.txt`), `${id}\n`);
    sh(worktreePath, "add", "-A");
    sh(worktreePath, "commit", "--quiet", "-m", `work ${id}`);
    return task({
      id,
      origin: { kind: "free-text" },
      inRepo: false,
      branch,
      worktreePath,
      ...patch,
    });
  }

  const headOf = (t: Task) => sh(t.worktreePath!, "rev-parse", "HEAD");

  it("keeps the head at the hidden ref, then removes the worktree and its branch", async () => {
    const t = await started("t1");
    const head = headOf(t);
    await expect(archiver().archive(t)).resolves.toEqual({ sha: head });
    expect(existsSync(t.worktreePath!)).toBe(false);
    expect(refOf("refs/heads/agent/t1")).toBeNull();
    expect(refOf(archivedRefFor("t1"))).toBe(head);
  });

  it("archives several tasks of one repo at once", async () => {
    const tasks = [await started("a"), await started("b"), await started("c")];
    const heads = tasks.map(headOf);
    const archive = archiver();
    await Promise.all(tasks.map((t) => archive.archive(t)));
    tasks.forEach((t, i) => {
      expect(existsSync(t.worktreePath!)).toBe(false);
      expect(refOf(`refs/heads/agent/${t.id}`)).toBeNull();
      expect(refOf(archivedRefFor(t.id))).toBe(heads[i]);
    });
  });

  it("removes a worktree with uncommitted changes", async () => {
    const t = await started("t1");
    writeFileSync(join(t.worktreePath!, "dirty.txt"), "unsaved\n");
    await archiver().archive(t);
    expect(existsSync(t.worktreePath!)).toBe(false);
  });

  it("keeps a PR task's branch", async () => {
    const t = await started("t1", {
      branch: "fix-login",
      origin: {
        kind: "github-pr",
        url: "https://github.com/acme/app/pull/7",
        owner: "acme",
        repo: "app",
        number: 7,
        connectionId: null,
      },
    });
    await archiver().archive(t);
    expect(existsSync(t.worktreePath!)).toBe(false);
    expect(refOf("refs/heads/fix-login")).not.toBeNull();
  });

  describe("a PR task on its own local branch", () => {
    async function prTask(): Promise<Task> {
      sh(repoPath, "branch", "fix-login");
      const t = await started("t1", {
        branch: "fix-login--t1",
        origin: {
          kind: "github-pr",
          url: "https://github.com/acme/app/pull/7",
          owner: "acme",
          repo: "app",
          number: 7,
          connectionId: null,
        },
      });
      return { ...t, branch: "fix-login", localBranch: "fix-login--t1" };
    }

    it("keeps its local branch on archive and checks it out again on restore", async () => {
      const t = await prTask();
      const head = headOf(t);
      const archive = archiver();
      await archive.archive(t);
      expect(refOf("refs/heads/fix-login--t1")).toBe(head);
      const restored = await archive.restore({
        ...t,
        worktreePath: null,
        worktreeRemovedAt: new Date(),
      });
      expect(restored).toEqual({
        worktreePath: worktreePathFor(repoPath, "t1"),
        branch: "fix-login",
      });
      expect(sh(restored.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe("fix-login--t1");
      expect(sh(restored.worktreePath, "rev-parse", "HEAD")).toBe(head);
    });

    it("takes the archived head from its local branch when the folder is missing", async () => {
      const t = await prTask();
      const head = headOf(t);
      rmSync(t.worktreePath!, { recursive: true, force: true });
      await expect(archiver().archive(t)).resolves.toEqual({ sha: head });
    });

    it("deletes its local branch on forget, never the PR head", async () => {
      const t = await prTask();
      const archive = archiver();
      await archive.archive(t);
      await archive.forget({ ...t, worktreePath: null, worktreeRemovedAt: new Date() });
      expect(refOf("refs/heads/fix-login--t1")).toBeNull();
      expect(refOf("refs/heads/fix-login")).not.toBeNull();
    });
  });

  /** How many worktrees git has registered, the repo folder included. */
  const worktreeCount = () =>
    sh(repoPath, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree ")).length;

  it("treats a missing worktree folder as removed, keeping the branch head at the hidden ref", async () => {
    const t = await started("t1");
    const head = headOf(t);
    rmSync(t.worktreePath!, { recursive: true, force: true });
    await expect(archiver().archive(t)).resolves.toEqual({ sha: head });
    expect(refOf(archivedRefFor("t1"))).toBe(head);
    expect(refOf("refs/heads/agent/t1")).toBeNull();
    expect(worktreeCount()).toBe(1);
  });

  it("keeps a PR task's branch when its worktree folder is missing", async () => {
    const t = await started("t1", {
      branch: "fix-login",
      origin: {
        kind: "github-pr",
        url: "https://github.com/acme/app/pull/7",
        owner: "acme",
        repo: "app",
        number: 7,
        connectionId: null,
      },
    });
    const head = headOf(t);
    rmSync(t.worktreePath!, { recursive: true, force: true });
    await expect(archiver().archive(t)).resolves.toEqual({ sha: head });
    expect(refOf("refs/heads/fix-login")).toBe(head);
    expect(refOf(archivedRefFor("t1"))).toBe(head);
  });

  it("uses an existing hidden ref when the folder and branch are already gone", async () => {
    const t = await started("t1");
    const head = headOf(t);
    sh(repoPath, "update-ref", archivedRefFor("t1"), head);
    rmSync(t.worktreePath!, { recursive: true, force: true });
    sh(repoPath, "worktree", "prune");
    sh(repoPath, "branch", "-D", "agent/t1");
    await expect(archiver().archive(t)).resolves.toEqual({ sha: head });
    expect(refOf(archivedRefFor("t1"))).toBe(head);
  });

  it("reports a partial removal when the folder and branch are gone with nothing to keep", async () => {
    const t = await started("t1");
    rmSync(t.worktreePath!, { recursive: true, force: true });
    // Deleted without pruning first, so the stale registration is still there.
    sh(repoPath, "update-ref", "-d", "refs/heads/agent/t1");
    expect(worktreeCount()).toBe(2);
    const error = await archiver()
      .archive(t)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceArchiveError);
    expect((error as WorkspaceArchiveError).partial).toBe(true);
    expect(refOf(archivedRefFor("t1"))).toBeNull();
    expect(worktreeCount()).toBe(1);
  });

  it("skips in-repo tasks and tasks without a worktree", async () => {
    const archive = archiver();
    await expect(
      archive.archive(task({ inRepo: true, branch: "agent/t1", worktreePath: repoPath })),
    ).resolves.toBeNull();
    await expect(archive.archive(task({ branch: "agent/t1" }))).resolves.toBeNull();
    expect(existsSync(repoPath)).toBe(true);
  });

  it("restores the worktree at the archived commit and deletes the ref", async () => {
    const t = await started("t1");
    const head = headOf(t);
    const archive = archiver();
    await archive.archive(t);
    const restored = await archive.restore({
      ...t,
      worktreePath: null,
      worktreeRemovedAt: new Date(),
    });
    expect(restored).toEqual({ worktreePath: worktreePathFor(repoPath, "t1"), branch: "agent/t1" });
    expect(sh(restored.worktreePath, "rev-parse", "HEAD")).toBe(head);
    expect(sh(restored.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe("agent/t1");
    expect(refOf(archivedRefFor("t1"))).toBeNull();
  });

  it("clears a leftover of a partial removal and checks out the surviving branch", async () => {
    const t = await started("t1");
    const head = headOf(t);
    sh(repoPath, "update-ref", archivedRefFor("t1"), head);
    rmSync(join(t.worktreePath!, "README.md"));
    const restored = await archiver().restore({ ...t, worktreeRemovedAt: new Date() });
    expect(existsSync(join(restored.worktreePath, "README.md"))).toBe(true);
    expect(sh(restored.worktreePath, "rev-parse", "HEAD")).toBe(head);
    expect(sh(restored.worktreePath, "symbolic-ref", "--short", "HEAD")).toBe("agent/t1");
  });

  it("refuses to restore without the archived commit", async () => {
    await expect(
      archiver().restore(task({ branch: "agent/t1", worktreeRemovedAt: new Date() })),
    ).rejects.toThrow("archived commit was not found");
  });

  it("recreates a delivered task's branch on forget and deletes the ref", async () => {
    const t = await started("t1");
    const head = headOf(t);
    const archive = archiver();
    await archive.archive(t);
    await archive.forget(
      { ...t, worktreePath: null, worktreeRemovedAt: new Date() },
      { keepBranch: true },
    );
    expect(refOf("refs/heads/agent/t1")).toBe(head);
    expect(refOf(archivedRefFor("t1"))).toBeNull();
  });

  it("clears a leftover and deletes a surviving branch on forget without keepBranch", async () => {
    const t = await started("t1");
    sh(repoPath, "update-ref", archivedRefFor("t1"), headOf(t));
    await archiver().forget({ ...t, worktreeRemovedAt: new Date() });
    expect(existsSync(t.worktreePath!)).toBe(false);
    expect(refOf("refs/heads/agent/t1")).toBeNull();
    expect(refOf(archivedRefFor("t1"))).toBeNull();
  });

  it("keeps the ref and reports a partial removal when files are already gone", async () => {
    const t = await started("t1");
    const failing = {
      ...service,
      removeWorktree: async () => {
        rmSync(join(t.worktreePath!, "README.md"));
        throw new Error("Permission denied");
      },
    };
    const error = await archiver(failing)
      .archive(t)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceArchiveError);
    expect((error as WorkspaceArchiveError).partial).toBe(true);
    expect(refOf(archivedRefFor("t1"))).not.toBeNull();
  });

  it("drops the ref and reports a clean failure when nothing was touched", async () => {
    const t = await started("t1");
    const failing = {
      ...service,
      removeWorktree: async () => {
        throw new Error("locked");
      },
    };
    const error = await archiver(failing)
      .archive(t)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceArchiveError);
    expect((error as WorkspaceArchiveError).partial).toBe(false);
    expect(refOf(archivedRefFor("t1"))).toBeNull();
    expect(existsSync(t.worktreePath!)).toBe(true);
  });
});

describe("createWorkspaceArchiver ordering", () => {
  const other = { ...repo, id: "r2", path: "/code/other" } as Repo;

  function setup() {
    const releases: (() => void)[] = [];
    const failures: boolean[] = [];
    const setRef = vi.fn<GitService["setRef"]>(async () => undefined);
    const removeWorktree = vi.fn<GitService["removeWorktree"]>(
      () =>
        new Promise<void>((resolve, reject) => {
          const fail = failures.shift() ?? false;
          releases.push(() => (fail ? reject(new Error("locked")) : resolve()));
        }),
    );
    const archive = createWorkspaceArchiver({
      git: {
        headSha: vi.fn(async () => "sha"),
        setRef,
        deleteRef: vi.fn(async () => undefined),
        refExists: vi.fn(async () => true),
        createBranchAt: vi.fn(async () => undefined),
        createWorktree: vi.fn<GitService["createWorktree"]>(),
        removeWorktree,
        worktreeIntact: vi.fn(async () => true),
      },
      repos: { get: (id) => [repo, other].find((r) => r.id === id) },
      claims: createInRepoClaims(),
    });
    return { archive, setRef, removeWorktree, releases, failures };
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const started = (id: string, repoId = "r1") =>
    task({
      id,
      repoId,
      origin: { kind: "free-text" },
      inRepo: false,
      branch: `agent/${id}`,
      worktreePath: join(tmpdir(), "blackwall-missing", id),
    });

  it("runs one repo's removals one at a time and other repos at once", async () => {
    const { archive, setRef, removeWorktree, releases } = setup();
    const first = archive.archive(started("a"));
    const second = archive.archive(started("b"));
    const elsewhere = archive.archive(started("c", "r2"));
    await flush();
    expect(setRef).toHaveBeenCalledTimes(2);
    expect(removeWorktree.mock.calls.map(([input]) => input.repoPath)).toEqual([
      "/code/app",
      "/code/other",
    ]);
    releases.shift()!();
    releases.shift()!();
    await Promise.all([first, elsewhere]);
    await flush();
    expect(setRef).toHaveBeenCalledTimes(3);
    expect(removeWorktree).toHaveBeenCalledTimes(3);
    releases.shift()!();
    await expect(second).resolves.toEqual({ sha: "sha" });
  });

  it("goes on after a failed removal", async () => {
    const { archive, removeWorktree, releases, failures } = setup();
    failures.push(true);
    const first = archive.archive(started("a"));
    const second = archive.archive(started("b"));
    await flush();
    expect(removeWorktree).toHaveBeenCalledOnce();
    releases.shift()!();
    await expect(first).rejects.toBeInstanceOf(WorkspaceArchiveError);
    await flush();
    expect(removeWorktree).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await expect(second).resolves.toEqual({ sha: "sha" });
  });

  it("runs exclusive work after the repo's queued work and before later work", async () => {
    const { archive, removeWorktree, releases } = setup();
    let finish!: () => void;
    const fn = vi.fn(() => new Promise<string>((resolve) => (finish = () => resolve("done"))));
    const first = archive.archive(started("a"));
    const exclusive = archive.exclusive("r1", fn);
    const later = archive.archive(started("c"));
    const elsewhere = vi.fn(async () => "elsewhere");
    await expect(archive.exclusive("r2", elsewhere)).resolves.toBe("elsewhere");
    await flush();
    expect(fn).not.toHaveBeenCalled();
    expect(removeWorktree).toHaveBeenCalledOnce();

    releases.shift()!();
    await first;
    await flush();
    expect(fn).toHaveBeenCalledOnce();
    expect(removeWorktree).toHaveBeenCalledOnce();

    finish();
    await expect(exclusive).resolves.toBe("done");
    await flush();
    expect(removeWorktree).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await expect(later).resolves.toEqual({ sha: "sha" });
  });
});

describe("inRepoHolder", () => {
  const inRepo = (patch: Partial<Task>) =>
    task({
      origin: { kind: "free-text" },
      title: "Fix login",
      inRepo: true,
      status: "running",
      worktreePath: "/code/app",
      ...patch,
    });

  const holder = (tasks: Task[], claims: InRepoClaims, exclude?: string) =>
    inRepoHolder({ repoId: "r1", tasks: { list: () => tasks }, claims, exclude });

  it("returns the task that claimed the folder", () => {
    const claims = createInRepoClaims();
    claims.claim("r1", "t1");
    const tasks = [inRepo({ id: "t1", worktreePath: null })];
    expect(holder(tasks, claims)?.id).toBe("t1");
  });

  it("falls back to an active in-repo task with a worktree path when nothing claimed the folder", () => {
    const tasks = [inRepo({ id: "t1", worktreePath: null }), inRepo({ id: "t2" })];
    expect(holder(tasks, createInRepoClaims())?.id).toBe("t2");
  });

  it("ignores done tasks, tasks of other repos and tasks that are not in-repo", () => {
    const tasks = [
      inRepo({ id: "done", status: "done" }),
      inRepo({ id: "other", repoId: "r2" }),
      inRepo({ id: "worktree", inRepo: false }),
    ];
    expect(holder(tasks, createInRepoClaims())).toBeUndefined();
  });

  it("releases a claim whose task is done or gone", () => {
    const claims = createInRepoClaims();
    claims.claim("r1", "t1");
    expect(holder([inRepo({ id: "t1", status: "done" })], claims)).toBeUndefined();
    expect(claims.holder("r1")).toBeUndefined();

    claims.claim("r1", "gone");
    expect(holder([], claims)).toBeUndefined();
    expect(claims.holder("r1")).toBeUndefined();
  });

  it("honours exclude, and does not release a claim held by the excluded task", () => {
    const claims = createInRepoClaims();
    const tasks = [inRepo({ id: "t1" })];
    expect(holder(tasks, claims, "t1")).toBeUndefined();

    claims.claim("r1", "t1");
    expect(holder([...tasks, inRepo({ id: "t2" })], claims, "t1")?.id).toBe("t2");
    expect(claims.holder("r1")).toBe("t1");
  });
});
