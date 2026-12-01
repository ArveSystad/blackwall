import { repoChatScope, type ChatScope, type ChatService } from "@blackwall/core";
import { chatActionProposalSchema, chatSendInputSchema } from "@blackwall/shared";
import { Hono, type Context } from "hono";
import { badRequest, readJson } from "./validation.js";

/** The chat service as the routes use it. */
export type ChatRouteService = Pick<ChatService, "get" | "send" | "markApplied" | "addAction">;

/** Which conversation a mount serves, from its path params. */
export type ChatScopeOf = (c: Context) => ChatScope;

/** The repo's chat, or the task's when the mount has a `:taskId`. */
export const repoScopeOf: ChatScopeOf = (c) =>
  repoChatScope(c.req.param("repoId") ?? "", c.req.param("taskId"));

/** An exploration's conversation, at a mount with `:explorationId`. */
export const explorationScopeOf: ChatScopeOf = (c) => ({
  kind: "exploration",
  explorationId: c.req.param("explorationId") ?? "",
});

/**
 * A chat conversation, mounted once per kind: at `/api/repos/:repoId/chat` for
 * the repo's chat, at `/api/repos/:repoId/tasks/:taskId/chat` for that task's
 * own (404 for a task that is not the repo's) and at
 * `/api/explorations/:explorationId/chat` for an exploration's; `scopeOf`
 * picks the conversation. A message is answered in the background (202);
 * progress and the answer arrive as `chat.upserted`. A message while the chat
 * answers is refused (409) unless it is `/clear`. The user can add an action
 * to an assistant message, e.g. to turn a reply into a task.
 */
export function chatRoutes(chat: ChatRouteService, scopeOf: ChatScopeOf = repoScopeOf): Hono {
  const routes = new Hono();

  routes.get("/", (c) => c.json(chat.get(scopeOf(c))));

  routes.post("/", async (c) => {
    const parsed = chatSendInputSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return badRequest(c, parsed.error.issues);
    }
    return c.json(chat.send(scopeOf(c), parsed.data.text), 202);
  });

  routes.post("/actions/:actionId/applied", (c) =>
    c.json(chat.markApplied(scopeOf(c), c.req.param("actionId"))),
  );

  routes.post("/messages/:messageId/actions", async (c) => {
    const parsed = chatActionProposalSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return badRequest(c, parsed.error.issues);
    }
    return c.json(chat.addAction(scopeOf(c), c.req.param("messageId"), parsed.data));
  });

  return routes;
}
