import type { RepoService } from "@blackwall/core";
import {
  cliCheckInputSchema,
  reorderReposInputSchema,
  repoCliEnvChangeSchema,
  repoCommitInputSchema,
  repoInputSchema,
  repoRelocateInputSchema,
  repoRenameInputSchema,
  repoScanInputSchema,
  repoUpdateSchema,
  type CliCheckInput,
  type CliCheckResult,
  type Repo,
  type RepoCommitResult,
  type RepoFile,
  type RepoRelocateResult,
  type RepoRenameResult,
  type RepoScanResult,
  type RepoSync,
  type RepoTree,
  type RepoView,
  type ServerEvent,
} from "@blackwall/shared";
import { Hono } from "hono";
import { inlineFileHeaders } from "./inline-file.js";
import { badRequest, readJson } from "./validation.js";

/**
 * Repo registry routes. Using a repo whose folder is gone throws
 * `StaleRepoError`, which the app's error handler turns into a `StaleRepo`
 * warning response after the repo has been removed from the registry.
 */
export function repoRoutes(
  repos: RepoService,
  {
    broadcast = () => undefined,
    onDeleted = () => undefined,
    checkCli,
  }: {
    broadcast?: (event: ServerEvent) => void;
    /** Called after a repo is removed from the registry, e.g. to stop its Run project run. */
    onDeleted?: (id: string) => void;
    /** Checks an agent CLI with the given environment in `cwd`; the route exists only with it. */
    checkCli?: (input: CliCheckInput, cwd: string) => Promise<CliCheckResult>;
  } = {},
): Hono {
  const routes = new Hono();

  routes.get("/", (c) => c.json<RepoView[]>(repos.list()));

  routes.post("/", async (c) => {
    const input = repoInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<Repo>(await repos.add(input.data), 201);
  });

  /** Registers every git repo under a root folder. */
  routes.post("/scan", async (c) => {
    const input = repoScanInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<RepoScanResult>(await repos.scan(input.data));
  });

  /** Sets the manual order; the body lists every repo id exactly once. */
  routes.post("/reorder", async (c) => {
    const input = reorderReposInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<RepoView[]>(repos.reorder(input.data.ids));
  });

  routes.get("/:id", (c) => c.json<Repo>(repos.get(c.req.param("id"))));

  routes.patch("/:id", async (c) => {
    const patch = repoUpdateSchema.safeParse(await readJson(c));
    if (!patch.success) return badRequest(c, patch.error.issues);
    return c.json<Repo>(repos.update(c.req.param("id"), patch.data));
  });

  routes.delete("/:id", (c) => {
    const id = c.req.param("id");
    repos.delete(id);
    onDeleted(id);
    return c.body(null, 204);
  });

  /**
   * Sets and unsets some of the repo's variables for one CLI, merged into the
   * stored ones so other names and CLIs stay as they are (the chat's `update-repo-env`).
   */
  routes.post("/:id/cli-env", async (c) => {
    const input = repoCliEnvChangeSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<Repo>(repos.patchCliEnv(c.req.param("id"), input.data));
  });

  if (checkCli) {
    /**
     * Runs the CLI's check commands (and, with `prompt`, one short read-only
     * request) with the body's environment, which may be unsaved, in the repo's folder.
     */
    routes.post("/:id/cli-check", async (c) => {
      const repo = repos.use(c.req.param("id"));
      const input = cliCheckInputSchema.safeParse(await readJson(c));
      if (!input.success) return badRequest(c, input.error.issues);
      return c.json<CliCheckResult>(await checkCli(input.data, repo.path));
    });
  }

  /** Re-reads the origin remote and its connection; a missing folder is a `StaleRepo`. */
  routes.post("/:id/refresh", async (c) => c.json<Repo>(await repos.refresh(c.req.param("id"))));

  /** Check commands suggested from the repo's build files, for "reset to suggested". */
  routes.get("/:id/suggested-checks", async (c) =>
    c.json<string[]>(await repos.suggestChecks(c.req.param("id"))),
  );

  /** Setup commands suggested from the repo's lockfiles, for "reset to suggested". */
  routes.get("/:id/suggested-setup", async (c) =>
    c.json<string[]>(await repos.suggestSetup(c.req.param("id"))),
  );

  /** Run commands suggested from the repo's build files, for "reset to suggested". */
  routes.get("/:id/suggested-run", async (c) =>
    c.json<string[]>(await repos.suggestRun(c.req.param("id"))),
  );

  /** Local main vs origin/main as of the last fetch; `null` without both refs. */
  routes.get("/:id/sync", async (c) =>
    c.json<RepoSync | null>(await repos.sync(c.req.param("id"))),
  );

  /** Pushes the local main branch to origin (user-confirmed from the Backlog; never forces). */
  routes.post("/:id/push", async (c) =>
    c.json<RepoSync | null>(await repos.push(c.req.param("id"))),
  );

  /** The working copy's files and changes, for the Code view. */
  routes.get("/:id/code/tree", async (c) =>
    c.json<RepoTree>(await repos.codeTree(c.req.param("id"))),
  );

  /** One working-copy file by its repo-relative `path`; 404 when git doesn't list it. */
  routes.get("/:id/code/file", async (c) => {
    const path = c.req.query("path");
    if (!path) return c.json({ error: "path is required" }, 400);
    return c.json<RepoFile>(await repos.codeFile(c.req.param("id"), path));
  });

  /**
   * One working-copy image (png, jpeg, gif, webp, svg) by its repo-relative
   * `path`, for `<img>` in rendered Markdown; 404 when git doesn't list it.
   * Served with the artifact route's sandboxing headers, which keep SVG inert.
   */
  routes.get("/:id/code/raw", async (c) => {
    const path = c.req.query("path");
    if (!path) return c.json({ error: "path is required" }, 400);
    const { bytes, contentType } = await repos.codeImage(c.req.param("id"), path);
    return c.body(new Uint8Array(bytes), 200, inlineFileHeaders(contentType, path, "inline"));
  });

  /**
   * Commits every change in the repo's own folder (never pushes). 409 when a
   * hook rejects it or the checkout is no longer on the body's `branch`.
   */
  routes.post("/:id/code/commit", async (c) => {
    const input = repoCommitInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<RepoCommitResult>(
      await repos.commit(c.req.param("id"), input.data.message, input.data.branch),
    );
  });

  /**
   * Renames the repo on GitHub, in `origin` and on disk, then in the records.
   * A failed step comes back as `failed` in a 200 result; retrying with the
   * same name resumes. Each task whose worktree moved is broadcast.
   */
  routes.post("/:id/rename", async (c) => {
    const input = repoRenameInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    const { result, tasks } = await repos.rename(c.req.param("id"), input.data.name);
    for (const task of tasks) broadcast({ type: "task.upserted", payload: { task } });
    return c.json<RepoRenameResult>(result);
  });

  /**
   * Points the repo at the folder the user moved or renamed it to; its
   * `<repo>.worktrees` follows when still next to the old folder. Each task
   * whose worktree moved is broadcast. A folder that can't be moved is a 409.
   */
  routes.post("/:id/relocate", async (c) => {
    const input = repoRelocateInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    const { repo, tasks } = await repos.relocate(c.req.param("id"), input.data.path);
    for (const task of tasks) broadcast({ type: "task.upserted", payload: { task } });
    return c.json<RepoRelocateResult>({ repo });
  });

  return routes;
}
