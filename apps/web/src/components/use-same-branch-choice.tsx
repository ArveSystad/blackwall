import type { Task, TaskOrigin } from "@blackwall/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { sameJiraIssue } from "../assigned-issues";
import { queryKeys } from "../query";
import { SameBranchChoiceDialog } from "./SameBranchChoiceDialog";

/** What to send as `parallel`: true runs now, false or undefined waits; "cancel" creates nothing. */
export type SameBranchChoice = boolean | undefined | "cancel";

/** Whether `other` is the same pull request or issue as `origin`; never for free-text. */
function sameOrigin(origin: TaskOrigin, other: TaskOrigin): boolean {
  switch (origin.kind) {
    case "free-text":
      return false;
    case "jira-issue":
      // The same key, on the same connection or with either left to the only Jira site.
      return (
        other.kind === "jira-issue" &&
        (sameJiraIssue(other, origin) || sameJiraIssue(origin, other))
      );
    case "github-pr":
    case "github-issue":
      return (
        other.kind === origin.kind &&
        other.number === origin.number &&
        other.owner.toLowerCase() === origin.owner.toLowerCase() &&
        other.repo.toLowerCase() === origin.repo.toLowerCase()
      );
  }
}

/**
 * The unarchived tasks of the repo that hold (or wait for) a slot on the same
 * pull request or issue as `origin`: those queued or running, the only ones
 * the new task would wait for. Empty for free-text origins.
 */
export function busySiblings(tasks: readonly Task[], origin: TaskOrigin, repoId: string): Task[] {
  return tasks.filter(
    (task) =>
      task.repoId === repoId &&
      task.archivedAt === null &&
      (task.status === "queued" || task.status === "running") &&
      sameOrigin(origin, task.origin),
  );
}

/** What `origin` is, as the same-branch dialog and banner name it. */
export function originSubject(origin: TaskOrigin): "pull request" | "issue" {
  return origin.kind === "github-pr" ? "pull request" : "issue";
}

/**
 * The tasks a queued PR or issue task waits behind: running tasks on the same
 * pull request or issue, as the scheduler keeps one per lane unless the task is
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
 * Asks whether a new PR or issue task runs now or waits when another task on
 * the same pull request or issue is queued or running, going by the cached
 * task list. Render
 * `dialog`; `askSameBranch` resolves undefined when there is nothing to ask.
 */
export function useSameBranchChoice() {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<{
    busy: Task[];
    subject: "pull request" | "issue";
    resolve: (choice: SameBranchChoice) => void;
  } | null>(null);

  const askSameBranch = useCallback(
    (origin: TaskOrigin, repoId: string): Promise<SameBranchChoice> => {
      const tasks = queryClient.getQueryData<Task[]>(queryKeys.tasks) ?? [];
      const busy = busySiblings(tasks, origin, repoId);
      if (busy.length === 0) return Promise.resolve(undefined);
      return new Promise<SameBranchChoice>((resolve) =>
        setAsking({ busy, subject: originSubject(origin), resolve }),
      );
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
      subject={asking.subject}
      onChoose={(parallel) => answer(parallel)}
      onClose={() => answer("cancel")}
    />
  );

  return { askSameBranch, dialog };
}
