import type { ExplorationService } from "@blackwall/core";
import {
  explorationPatchSchema,
  newExplorationInputSchema,
  type Exploration,
} from "@blackwall/shared";
import { Hono } from "hono";
import { badRequest, readJson } from "./validation.js";

/** The exploration service as the routes use it. */
export type ExplorationRouteService = Pick<
  ExplorationService,
  "list" | "create" | "update" | "markRead" | "delete"
>;

/**
 * Discover's explorations, mounted at `/api/explorations`. Creating one checks
 * its repos (404 for an unknown one) and may send the first message; its
 * conversation lives at `/api/explorations/:explorationId/chat`. `/read`
 * clears `unread` without changing `updatedAt`. Unknown ids are 404.
 */
export function explorationRoutes(explorations: ExplorationRouteService): Hono {
  const routes = new Hono();

  routes.get("/", (c) => c.json<Exploration[]>(explorations.list()));

  routes.post("/", async (c) => {
    const input = newExplorationInputSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<Exploration>(explorations.create(input.data), 201);
  });

  routes.patch("/:id", async (c) => {
    const input = explorationPatchSchema.safeParse(await readJson(c));
    if (!input.success) return badRequest(c, input.error.issues);
    return c.json<Exploration>(explorations.update(c.req.param("id"), input.data));
  });

  routes.post("/:id/read", (c) => {
    explorations.markRead(c.req.param("id"));
    return c.body(null, 204);
  });

  routes.delete("/:id", async (c) => {
    await explorations.delete(c.req.param("id"));
    return c.body(null, 204);
  });

  return routes;
}
