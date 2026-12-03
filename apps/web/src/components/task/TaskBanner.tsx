import { ciNeedsYou, IMPORT_INTERRUPTED_ERROR, type Task } from "@blackwall/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { focusTaskChat } from "../../chat";
import { cn } from "../../lib/utils";
import { queryKeys, tasksQuery } from "../../query";
import { subtaskProgress } from "../../subtasks";
import { canArchive, ciBanner, gateBanner, isStoppedByUser, type TaskTab } from "../../task-view";
import { FailedIcon, LinkIcon, PausedIcon, StopIcon } from "../icons";
import { NeedsBanner } from "../NeedsBanner";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Kbd } from "../ui/kbd";
import { useArchive } from "../use-archive-launches";
import { originSubject, waitingFor } from "../use-same-branch-choice";
import {
  answerGate,
  approvePlan,
  archive,
  fixCi,
  resume,
  runNow,
  type PlanComment,
} from "./actions";
import type { TaskAction } from "./use-task-action";

export interface BannerCounts {
  openQuestions: number;
  blocking: number;
  round: number;
  /** Findings that need a fix-or-ignore decision at the current gate (see `undecidedFindings`). */
  undecided: number;
}

/** Why a button waits on the user's decisions on findings; undefined when it does not. */
function undecidedTitle(undecided: number, what: string): string | undefined {
  if (undecided === 0) return undefined;
  return `Force fix or ignore ${undecided === 1 ? "the open finding" : `each of the ${undecided} open findings`} in Findings to ${what}`;
}

function NeedsActions({
  task,
  action,
  counts,
  planComment,
  tab,
  onTab,
}: {
  task: Task;
  action: TaskAction;
  counts: BannerCounts;
  planComment: PlanComment;
  tab: TaskTab;
  onTab: (tab: TaskTab) => void;
}) {
  switch (task.gate) {
    case "questions":
      return tab === "grill" ? null : (
        <Button variant="needs" onClick={() => onTab("grill")}>
          Answer questions
        </Button>
      );
    case "plan-approval":
      return (
        <>
          <Button
            variant="ghost"
            disabled={action.pending}
            onClick={() => {
              onTab("plan");
              focusTaskChat();
            }}
          >
            Request changes
            <Kbd>R</Kbd>
          </Button>
          <Button
            variant="needs"
            disabled={action.pending}
            onClick={() => void approvePlan(action, task, planComment)}
          >
            {task.subtasks.length > 0 ? "Approve & start subtasks" : "Approve plan"}
            <Kbd onFill>A</Kbd>
          </Button>
        </>
      );
    case "triage":
      if (task.mode === "review") {
        return tab === "finish" ? null : (
          <Button variant="needs" onClick={() => onTab("finish")}>
            Choose findings to post
          </Button>
        );
      }
      return (
        <>
          {tab !== "findings" && (
            <Button variant="ghost" onClick={() => onTab("findings")}>
              Open findings
            </Button>
          )}
          <Button
            variant="needs"
            disabled={action.pending || counts.undecided > 0}
            title={undecidedTitle(counts.undecided, "continue")}
            onClick={() =>
              void answerGate(
                action,
                task,
                { decision: "approve" },
                counts.blocking > 0 ? "Start fix round" : "Continue to finish",
              )
            }
          >
            {counts.blocking > 0 ? `Start fix round ${counts.round + 1}` : "Continue to finish"}
          </Button>
        </>
      );
    case "escalation":
      return (
        <>
          <Button
            variant="ghost"
            disabled={action.pending}
            onClick={() => void answerGate(action, task, { decision: "revise" }, "One more round")}
          >
            One more fix round
          </Button>
          <Button
            variant="needs"
            disabled={action.pending || counts.undecided > 0}
            title={undecidedTitle(counts.undecided, "accept the code as is")}
            onClick={() => void answerGate(action, task, { decision: "approve" }, "Accept as is")}
          >
            Accept as is
          </Button>
        </>
      );
    case "finish":
      return tab === "finish" ? null : (
        <Button variant="needs" onClick={() => onTab("finish")}>
          Review outbound actions
        </Button>
      );
    default:
      return null;
  }
}

/** A task split into subtasks, waiting on them: how many are done, and that it moves on by itself. */
function WaitingBanner({ task, onTab }: { task: Task; onTab: (tab: TaskTab) => void }) {
  const tasks = useQuery(tasksQuery);
  const progress = subtaskProgress(tasks.data ?? [], task.id) ?? { done: 0, total: 0 };
  return (
    <div className="px-5 pt-3">
      <div
        role="status"
        className="bw-chamfer flex flex-wrap items-center gap-3.5 bg-sidebar px-4 py-3.5 [--bw-chamfer-line:var(--border-strong)]"
      >
        <LinkIcon size="lg" className="text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-semibold text-foreground-strong">
            Waiting on {progress.total} {progress.total === 1 ? "subtask" : "subtasks"},{" "}
            {progress.done} done
          </span>
          <span className="text-[12.5px]">
            Each subtask runs in its own repo. This task moves on once they are all done.
          </span>
        </div>
        <Button variant="ghost" onClick={() => onTab("plan")}>
          Show subtasks
        </Button>
      </div>
    </div>
  );
}

/**
 * A queued PR or issue task waiting behind running tasks on the same pull
 * request or issue:
 * names and links them, with Run now to start it alongside. Just `error`
 * (or nothing) when it waits on nothing there.
 */
function QueuedBanner({
  task,
  action,
  error,
}: {
  task: Task;
  action: TaskAction;
  error: ReactNode;
}) {
  const tasks = useQuery(tasksQuery);
  const blockers = waitingFor(tasks.data ?? [], task);
  if (blockers.length === 0) return error ? <div className="px-5 pt-3">{error}</div> : null;
  return (
    <div className="flex flex-col gap-1.5 px-5 pt-3">
      <div
        role="status"
        className="bw-chamfer flex flex-wrap items-center gap-3.5 bg-sidebar px-4 py-3.5 [--bw-chamfer-line:var(--border-strong)]"
      >
        <PausedIcon size="lg" className="text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-semibold text-foreground-strong">
            Waiting for another task on this {originSubject(task.origin)}
          </span>
          <span className="text-[12.5px]">
            Queued behind{" "}
            {blockers.map((blocker, i) => (
              <Fragment key={blocker.id}>
                {i > 0 && (i === blockers.length - 1 ? " and " : ", ")}
                <Link
                  to="/tasks/$taskId"
                  params={{ taskId: blocker.id }}
                  className="font-medium text-foreground"
                >
                  {blocker.title}
                </Link>
              </Fragment>
            ))}{" "}
            (running). Run now starts it alongside in its own worktree; their pushes can conflict.
          </span>
        </div>
        <Button
          variant="primary"
          disabled={action.pending}
          onClick={() => void runNow(action, task)}
        >
          Run now
        </Button>
      </div>
      {error}
    </div>
  );
}

/**
 * Needs-you banner (a gate, or failed CI on a done task with Fix CI), or the
 * interrupted / failed card with Resume (and Archive once it delivered), or
 * the waiting card of a task split into subtasks, or the queued card of a PR
 * or issue task waiting behind another, with Run now. Nothing for
 * other states.
 */
export function TaskBanner({
  task,
  action,
  counts,
  planComment,
  tab,
  onTab,
  onDelete,
}: {
  task: Task;
  action: TaskAction;
  counts: BannerCounts;
  /** The plan approval's issue comment, shared with the Plan tab's Approve plan. */
  planComment: PlanComment;
  tab: TaskTab;
  onTab: (tab: TaskTab) => void;
  onDelete: () => void;
}) {
  const queryClient = useQueryClient();
  const launch = useArchive();
  const error = action.error && <ErrorText>{action.error}</ErrorText>;

  async function archiveTask() {
    try {
      await launch.crumble(task, async () => (await archive(action, task)) !== undefined);
    } finally {
      // The task.upserted event may arrive after the response.
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks, exact: true });
    }
  }

  if (task.status === "needs-you") {
    const copy = gateBanner(task, counts);
    return (
      <div className="flex flex-col gap-1.5 px-5 pt-3">
        <NeedsBanner
          title={copy.title}
          actions={
            <NeedsActions
              task={task}
              action={action}
              counts={counts}
              planComment={planComment}
              tab={tab}
              onTab={onTab}
            />
          }
        >
          {copy.detail}
        </NeedsBanner>
        {error}
      </div>
    );
  }

  if (ciNeedsYou(task) && task.ci) {
    const copy = ciBanner(task.ci);
    return (
      <div className="flex flex-col gap-1.5 px-5 pt-3">
        <NeedsBanner
          title={copy.title}
          actions={
            // The Finish tab has its own Fix CI next to the checks.
            tab === "finish" ? null : (
              <Button
                variant="needs"
                disabled={action.pending}
                onClick={() => void fixCi(action, task)}
              >
                Fix CI
              </Button>
            )
          }
        >
          {copy.detail}
        </NeedsBanner>
        {error}
      </div>
    );
  }

  if (task.status === "interrupted" || task.status === "failed") {
    const failed = task.status === "failed";
    const stoppedByUser = isStoppedByUser(task);
    const Icon = failed ? FailedIcon : stoppedByUser ? StopIcon : PausedIcon;
    return (
      <div className="flex flex-col gap-1.5 px-5 pt-3">
        <div
          role="status"
          className={cn(
            "bw-chamfer flex flex-wrap items-start gap-3.5 bg-sidebar px-4 py-3.5",
            failed
              ? "[--bw-chamfer-line:color-mix(in_oklab,var(--st-failed)_45%,transparent)]"
              : "[--bw-chamfer-line:color-mix(in_oklab,var(--st-interrupted)_40%,transparent)]",
          )}
        >
          <Icon size="lg" className={cn("mt-0.5", failed ? "text-failed" : "text-interrupted")} />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="font-semibold text-foreground-strong">
              {failed ? "The task failed" : stoppedByUser ? "Stopped" : "Stopped mid-step"}
            </span>
            {stoppedByUser && task.gate !== null ? (
              <span className="text-[12.5px]">
                You stopped this task while it waited on you. The worktree is intact; Resume puts it
                back where it waited, or Delete removes the task.
              </span>
            ) : stoppedByUser ? (
              <span className="text-[12.5px]">
                You stopped this task. The worktree is intact; Resume continues the agent&apos;s
                session where it stopped, or Delete removes the task.
              </span>
            ) : failed ? (
              <pre className="m-0 max-h-48 overflow-auto font-mono text-code whitespace-pre-wrap text-foreground">
                {task.error ?? "No error was recorded."}
              </pre>
            ) : task.error === IMPORT_INTERRUPTED_ERROR ? (
              <span className="text-[12.5px]">
                A data import found this task running or queued and stopped it. Resume continues it
                where it stopped.
              </span>
            ) : (
              <span className="text-[12.5px]">
                blackwall shut down while an agent was running. The worktree is intact; Resume
                continues the agent&apos;s session with its context.
              </span>
            )}
          </div>
          {stoppedByUser && (
            <Button variant="ghost" className="hover:text-destructive" onClick={onDelete}>
              Delete
            </Button>
          )}
          {canArchive(task) && (
            <Button
              variant="ghost"
              title="Move the task to the repo's archive"
              disabled={action.pending}
              onClick={() => void archiveTask()}
            >
              Archive
            </Button>
          )}
          <Button
            variant="primary"
            disabled={action.pending}
            onClick={() => void resume(action, task)}
          >
            {failed ? "Retry" : "Resume"}
            <Kbd onFill>R</Kbd>
          </Button>
        </div>
        {error}
      </div>
    );
  }

  if (task.status === "waiting") return <WaitingBanner task={task} onTab={onTab} />;

  if (task.status === "queued") return <QueuedBanner task={task} action={action} error={error} />;

  return error ? <div className="px-5 pt-3">{error}</div> : null;
}
