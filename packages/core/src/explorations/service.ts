import {
  DEFAULT_EXPLORATION_TITLE,
  type Exploration,
  type ExplorationPatch,
  type NewExplorationInput,
} from "@blackwall/shared";
import type { ChatService } from "../chat/service.js";
import type { ExplorationRow, Repositories } from "../db/repositories.js";
import { RepoNotFoundError } from "../repos/service.js";
import { ExplorationNotFoundError } from "./errors.js";

export { ExplorationNotFoundError } from "./errors.js";

export interface ExplorationServiceOptions {
  explorations: Pick<
    Repositories["explorations"],
    "list" | "get" | "insert" | "update" | "setUnread" | "delete"
  >;
  repos: Pick<Repositories["repos"], "get">;
  chat: Pick<ChatService, "isBusy" | "send" | "forgetExploration">;
}

export type ExplorationService = ReturnType<typeof createExplorationService>;

/**
 * Discover's explorations: conversations about a set of repos (the first is
 * home), kept for later. Their messages run through the chat service; `busy`
 * comes from it, `unread` is set by it when a turn ends and cleared here.
 */
export function createExplorationService({ explorations, repos, chat }: ExplorationServiceOptions) {
  const scopeOf = (explorationId: string) => ({ kind: "exploration" as const, explorationId });

  function toExploration(row: ExplorationRow): Exploration {
    return { ...row, busy: chat.isBusy(scopeOf(row.id)) };
  }

  function rowOf(id: string): ExplorationRow {
    const row = explorations.get(id);
    if (!row) throw new ExplorationNotFoundError(id);
    return row;
  }

  /** The ids once each, in order; {@link RepoNotFoundError} for an unknown one. */
  function checkedScope(repoIds: readonly string[]): string[] {
    const unique = [...new Set(repoIds)];
    for (const id of unique) if (!repos.get(id)) throw new RepoNotFoundError(id);
    return unique;
  }

  return {
    /** Newest-updated first. */
    list(): Exploration[] {
      return explorations.list().map(toExploration);
    },

    get(id: string): Exploration {
      return toExploration(rowOf(id));
    },

    /**
     * Starts an exploration over registered repos; with `message`, sends it
     * as the first message (which names the exploration). The scope is checked
     * before anything is stored, and a first send that fails removes the row.
     */
    create({ repoIds, title, message }: NewExplorationInput): Exploration {
      const scope = checkedScope(repoIds);
      const row = explorations.insert({
        title: title ?? DEFAULT_EXPLORATION_TITLE,
        repoIds: scope,
      });
      if (message !== undefined) {
        try {
          chat.send(scopeOf(row.id), message);
        } catch (error) {
          explorations.delete(row.id);
          throw error;
        }
      }
      return toExploration(rowOf(row.id));
    },

    /**
     * Renames it, changes its scope (every repo must be registered) or
     * attaches an issue (null detaches it; not checked against the scope).
     */
    update(id: string, patch: ExplorationPatch): Exploration {
      rowOf(id);
      const next = {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.repoIds !== undefined ? { repoIds: checkedScope(patch.repoIds) } : {}),
        ...(patch.issue !== undefined ? { issue: patch.issue } : {}),
      };
      return toExploration(explorations.update(id, next));
    },

    /** The user has seen its latest reply; leaves `updatedAt` alone. */
    markRead(id: string): void {
      if (!explorations.setUnread(id, false)) throw new ExplorationNotFoundError(id);
    },

    /** Ends its running answer, then deletes it with its messages. */
    async delete(id: string): Promise<void> {
      rowOf(id);
      await chat.forgetExploration(id);
      explorations.delete(id);
    },
  };
}
