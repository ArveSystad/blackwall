import type { Task, TaskOrigin } from "@blackwall/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { queryKeys } from "../query";
import { SameBranchChoiceDialog } from "./SameBranchChoiceDialog";

/** What to send as `parallel`: true runs now, false or undefined waits; "cancel" creates nothing. */
export type SameBranchChoice = boolean | undefined | "cancel";

/**
 * The unarchived tasks of the repo that hold (or wait for) a slot on the same
 * pull request as `origin`: those queued or running, the only ones the new
 * task would wait for. Empty for other origins.
 */
export function busySiblings(tasks: readonly Task[], origin: TaskOrigin, repoId: string): Task[] {
  if (origin.kind !== "github-pr") return [];
  const owner = origin.owner.toLowerCase();
  const repo = origin.repo.toLowerCase();
  return tasks.filter(
    (task) =>
      task.repoId === repoId &&
      task.archivedAt === null &&
      (task.status === "queued" || task.status === "running") &&
      task.origin.kind === "github-pr" &&
      task.origin.number === origin.number &&
      task.origin.owner.toLowerCase() === owner &&
      task.origin.repo.toLowerCase() === repo,
  );
}

/**
 * The tasks a queued PR task waits behind: running tasks on the same pull
 * request, as the scheduler keeps one per pull request unless the task is
 * `parallel`. Queued siblings and those waiting at a gate hold no slot. Empty
 * unless `task` is queued and not parallel.
 */
export function waitingFor(tasks: readonly Task[], task: Task): Task[] {
  if (task.status !== "queued" || task.parallel) return [];
  return busySiblings(tasks, task.origin, task.repoId).filter(
    (t) => t.id !== task.id && t.status === "running",
  );
}

/**
 * Asks whether a new PR task runs now or waits when another task on the same
 * pull request is queued or running, going by the cached task list. Render
 * `dialog`; `askSameBranch` resolves undefined when there is nothing to ask.
 */
export function useSameBranchChoice() {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<{
    busy: Task[];
    resolve: (choice: SameBranchChoice) => void;
  } | null>(null);

  const askSameBranch = useCallback(
    (origin: TaskOrigin, repoId: string): Promise<SameBranchChoice> => {
      const tasks = queryClient.getQueryData<Task[]>(queryKeys.tasks) ?? [];
      const busy = busySiblings(tasks, origin, repoId);
      if (busy.length === 0) return Promise.resolve(undefined);
      return new Promise<SameBranchChoice>((resolve) => setAsking({ busy, resolve }));
    },
    [queryClient],
  );

  const answer = (choice: SameBranchChoice) => {
    asking?.resolve(choice);
    setAsking(null);
  };

  const dialog = asking && (
    <SameBranchChoiceDialog
      busy={asking.busy}
      onChoose={(parallel) => answer(parallel)}
      onClose={() => answer("cancel")}
    />
  );

  return { askSameBranch, dialog };
}
