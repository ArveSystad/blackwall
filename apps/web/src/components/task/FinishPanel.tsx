import {
  ciNeedsYou,
  isUserComment,
  planListsFollowUps,
  type DeliveryAction,
  type DeliveryPlan,
  type DeliveryTarget,
  type Finding,
  type FollowUpDestination,
  type PullRequestRefresh,
  type Task,
  type TaskCi,
} from "@blackwall/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteFinding, refreshPullRequest } from "../../api";
import { isModKey, isTypingTarget, modKeyLabel, useWindowKeydown } from "../../keyboard";
import { cn } from "../../lib/utils";
import { queryKeys, taskDeliveryQuery } from "../../query";
import { errorMessage } from "../../settings-forms";
import { isSplitParent } from "../../subtasks";
import { ranUnrestricted } from "../../trust";
import {
  canDeleteFinding,
  canFixPrComments,
  canReReview,
  carryPicks,
  checkPassed,
  confirmLabel,
  deliveryActionCopy,
  findingLocation,
  findingPreview,
  finishBusy,
  initialTicks,
  isReviewTriage,
  toggleTick,
  undecidedFindings,
} from "../../task-view";
import { CiBadge } from "../CiBadge";
import { CiChecksList } from "../CiChecksList";
import { SuggestedFix } from "../FindingRow";
import { CheckIcon, ChevronRightIcon, SpinnerIcon, WallIcon, WarnIcon } from "../icons";
import { Markdown } from "../Markdown";
import { OutboundAction } from "../OutboundAction";
import { Segmented, type SegmentedOption } from "../Segmented";
import { SeverityChip } from "../SeverityChip";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Kbd } from "../ui/kbd";
import { answerGate, fixCi, fixPrComments, reReview } from "./actions";
import { StartedSubtasks } from "./SubtaskList";
import type { TaskData } from "./use-task-data";
import type { TaskAction } from "./use-task-action";

const TARGET_LABELS: Record<DeliveryTarget, string> = {
  "push-branch": "Pushed the branch",
  "open-pr": "Opened a pull request",
  "pr-comment": "Commented on the pull request",
  "jira-comment": "Commented on the Jira issue",
  "issue-comment": "Commented on the issue",
  "merge-main": "Merged into the local default branch",
  "pr-review": "Posted the review",
  "create-tasks": "Created follow-up tasks",
};

function Summary({ task, data }: { task: Task; data: TaskData }) {
  const findings = data.visibleFindings;
  const fixed = findings.filter((f) => f.status === "fixed").length;
  const ignored = findings.filter((f) => f.status === "force-ignore").length;
  const open = findings.filter((f) => f.status === "open" || f.status === "force-fix").length;
  const passed = data.checks.filter(checkPassed).length;
  const resolved = [...new Set(data.deliveryConflicts.flatMap((c) => c.files))];
  return (
    <section
      aria-label="Summary"
      className="flex h-full min-w-0 flex-[1_1_420px] flex-col gap-4 overflow-auto px-6 pt-[18px] pb-6"
    >
      <div className="flex flex-wrap gap-x-[18px] gap-y-1.5 text-meta text-muted-foreground">
        {task.mode !== "review" && (
          <span>
            <span className="mono text-foreground-strong">{data.round}</span>{" "}
            {data.round === 1 ? "fix round" : "fix rounds"}
          </span>
        )}
        <span>
          <span className="mono text-foreground-strong">{fixed}</span> findings fixed,{" "}
          <span className="mono text-foreground-strong">{ignored}</span> ignored,{" "}
          <span className="mono text-foreground-strong">{open}</span> open
        </span>
        {data.checks.length > 0 && (
          <span className={passed === data.checks.length ? "text-done" : "text-failed"}>
            Checks {passed}/{data.checks.length} passed
          </span>
        )}
      </div>
      {isSplitParent(task) ? (
        <div className="flex max-w-[680px] flex-col gap-2">
          <span className="label text-muted-foreground">Subtasks</span>
          <StartedSubtasks task={task} />
          <p className="m-0 text-meta text-muted-foreground">
            Each subtask has its own summary and delivery.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <span className="label text-muted-foreground">Summary</span>
          {task.summary ? (
            <Markdown className="max-w-[680px]">{task.summary}</Markdown>
          ) : (
            <p className="m-0 text-muted-foreground">
              {task.mode === "review"
                ? "Review PR tasks post their findings; there is no summary."
                : "Summary pending. The summarizer writes it before finish."}
            </p>
          )}
        </div>
      )}
      {task.status === "done" && (
        <div className="flex flex-col gap-2">
          <span className="label text-muted-foreground">Delivered</span>
          {task.deliveryTargets.length === 0 ? (
            <p className="m-0 text-foreground">Kept local. Nothing left this machine.</p>
          ) : (
            <ul className="m-0 flex flex-col gap-1 pl-[18px]">
              {task.deliveryTargets.map((target) => (
                <li key={target}>
                  {TARGET_LABELS[target]}
                  {target === "merge-main" && resolved.length > 0 && (
                    <span className="text-muted-foreground">
                      {" "}
                      (resolved conflicts in <span className="mono">{resolved.join(", ")}</span>)
                    </span>
                  )}
                  {target === "create-tasks" && data.followUpIssues.length > 0 && (
                    <ul
                      aria-label="Follow-up issues"
                      className="m-0 flex flex-col gap-0.5 pl-[18px]"
                    >
                      {data.followUpIssues.map((issue) => (
                        <li key={issue.url}>
                          <a
                            href={issue.url}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            {issue.title || issue.url}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The findings a review posts, each pickable and, where allowed, deletable,
 * with its location and a preview of why, expanding to the full explanation
 * and suggested fix.
 */
function ReviewFindings({
  task,
  ids,
  findings,
  selected,
  onChange,
  disabled,
}: {
  task: Task;
  ids: readonly string[];
  findings: readonly Finding[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function remove(finding: Finding) {
    setPending(finding.id);
    setError(null);
    try {
      const { deletedIds } = await deleteFinding(task.id, finding.id);
      const deleted = new Set(deletedIds);
      queryClient.setQueryData<Finding[]>(queryKeys.taskFindings(task.id), (list) =>
        list?.filter((f) => !deleted.has(f.id)),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.taskDelivery(task.id) });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  }

  const offered = ids.flatMap((id) => findings.filter((f) => f.id === id));
  if (offered.length === 0) {
    return <p className="m-0 text-meta text-muted-foreground">No findings to post.</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {offered.map((f) => {
          const location = findingLocation(f);
          const preview = findingPreview(f.explanation);
          const open = expanded === f.id;
          const fix = f.suggestedFix?.trim();
          return (
            <li key={f.id} className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 items-start gap-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-meta">
                  <input
                    type="checkbox"
                    className="mt-0.5 flex-none"
                    checked={selected.has(f.id)}
                    disabled={disabled}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(f.id);
                      else next.delete(f.id);
                      onChange(next);
                    }}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex min-w-0 items-start gap-2">
                      <SeverityChip severity={f.severity} />
                      {isUserComment(f) && <span className="text-muted-foreground">You</span>}
                      <span className="line-clamp-2 min-w-0 break-words text-foreground">
                        {f.title}
                      </span>
                    </span>
                    {(location || preview) && (
                      <span className="truncate text-muted-foreground">
                        {location && <span className="mono">{location}</span>}
                        {location && preview && " · "}
                        {preview}
                      </span>
                    )}
                  </span>
                </label>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={`Show details for ${f.title}`}
                  onClick={() => setExpanded(open ? null : f.id)}
                  className="flex size-6 flex-none cursor-pointer items-center justify-center bg-transparent text-faint hover:text-foreground"
                >
                  <ChevronRightIcon size="sm" className={cn(open && "rotate-90")} />
                </button>
                {canDeleteFinding(task, f) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="hover:text-destructive"
                    disabled={pending !== null || disabled}
                    title="Deletes this finding; it will not be posted"
                    onClick={() => void remove(f)}
                  >
                    Delete
                  </Button>
                )}
              </div>
              {open && (
                <div className="flex min-w-0 flex-col gap-2 pb-1 pl-6">
                  <span className="label text-muted-foreground">Why</span>
                  <Markdown illustrations className="min-w-0 break-words">
                    {f.explanation}
                  </Markdown>
                  {fix && (
                    <>
                      <span className="label text-muted-foreground">Suggested fix</span>
                      <SuggestedFix fix={fix} />
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}

type FollowUpItem = Extract<DeliveryAction, { kind: "create-tasks" }>["items"][number];

const DESTINATION_OPTIONS: readonly SegmentedOption<FollowUpDestination>[] = [
  { value: "backlog", label: "Backlog" },
  { value: "github-issue", label: "GitHub issue" },
];

/**
 * The follow-ups to create, each with its destination when its repo can take
 * GitHub issues. Items an earlier attempt created show where they went instead.
 */
function FollowUpPicks({
  items,
  selected,
  onChange,
  destinations,
  onDestinationChange,
  disabled,
}: {
  items: readonly FollowUpItem[];
  selected: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
  destinations: ReadonlyMap<number, FollowUpDestination>;
  onDestinationChange: (index: number, destination: FollowUpDestination) => void;
  disabled: boolean;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((item, index) => {
        if (item.created) {
          return (
            <li key={index} className="flex min-w-0 items-start gap-2 text-meta">
              <CheckIcon size="sm" className="mt-0.5 flex-none text-done" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-foreground">{item.title}</span>
                {item.created.url ? (
                  <a
                    href={item.created.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mono truncate text-muted-foreground underline"
                  >
                    {item.created.url}
                  </a>
                ) : (
                  <span className="truncate text-muted-foreground">
                    In backlog of <span className="mono">{item.repoName}</span>
                  </span>
                )}
              </span>
            </li>
          );
        }
        const destination = destinations.get(index) ?? "backlog";
        const issueTarget = item.issueTarget;
        return (
          <li key={index} className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <label className="flex min-w-0 cursor-pointer items-start gap-2 text-meta">
              <input
                type="checkbox"
                className="mt-0.5 flex-none"
                checked={selected.has(index)}
                disabled={disabled}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(index);
                  else next.delete(index);
                  onChange(next);
                }}
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-foreground">{item.title}</span>
                <span className="mono truncate text-muted-foreground">
                  {issueTarget && destination === "github-issue"
                    ? `${issueTarget.owner}/${issueTarget.repo}`
                    : item.repoName}
                </span>
                {item.description && (
                  <span className="line-clamp-2 text-meta text-muted-foreground">
                    {item.description}
                  </span>
                )}
              </span>
            </label>
            {issueTarget && (
              <Segmented
                label={`Destination for ${item.title}`}
                value={destination}
                options={DESTINATION_OPTIONS}
                onChange={(next) => onDestinationChange(index, next)}
                disabled={disabled || !selected.has(index)}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The review findings offered for posting and those the user picked, as of the last plan. */
interface ReviewPicks {
  offered: ReadonlySet<string>;
  picked: ReadonlySet<string>;
}

export function Outbound({
  task,
  plan,
  findings,
  action,
  loadPicks,
  onPicksChange,
  undecided = 0,
}: {
  task: Task;
  plan: DeliveryPlan;
  findings: readonly Finding[];
  action: TaskAction;
  /** Findings still waiting on the user's decision; confirming waits for them. */
  undecided?: number;
  /** The picks before the plan was refetched, to carry over (see `carryPicks`). */
  loadPicks: () => ReviewPicks | undefined;
  onPicksChange: (picks: ReviewPicks) => void;
}) {
  const done = new Set(plan.completed);
  const [ticked, setTicked] = useState<ReadonlySet<DeliveryTarget>>(() => initialTicks(plan));
  const [squash, setSquash] = useState(false);
  const review = plan.actions.find(
    (a): a is Extract<DeliveryAction, { kind: "pr-review" }> => a.kind === "pr-review",
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(() =>
    carryPicks(loadPicks(), review?.findingIds ?? []),
  );
  // Approve by default when the review offers nothing to post; remounts with the plan.
  const [approve, setApprove] = useState(() => (review?.findingIds.length ?? 0) === 0);
  const offeredIds = review?.findingIds;
  useEffect(() => {
    onPicksChange({ offered: new Set(offeredIds), picked });
  }, [offeredIds, picked, onPicksChange]);
  const createTasks = plan.actions.find(
    (a): a is Extract<DeliveryAction, { kind: "create-tasks" }> => a.kind === "create-tasks",
  );
  // Items an earlier attempt created are not offered again.
  const [followUps, setFollowUps] = useState<ReadonlySet<number>>(
    () => new Set(createTasks?.items.flatMap((item, index) => (item.created ? [] : [index]))),
  );
  const [destinations, setDestinations] = useState<ReadonlyMap<number, FollowUpDestination>>(
    () => new Map(),
  );
  const issuePicks = [...followUps]
    .filter((index) => destinations.get(index) === "github-issue")
    .sort((a, b) => a - b);

  // Creating no follow-ups is not creating them at all.
  const chosen = plan.actions
    .map((a) => a.kind)
    .filter((k) => ticked.has(k) && !done.has(k))
    .filter((k) => k !== "create-tasks" || followUps.size > 0);
  const reviewing = isReviewTriage(task);
  const busy = finishBusy(task, action.pending);
  // A split task has no code of its own: no squash and no fix round.
  const split = isSplitParent(task);

  function confirm() {
    if (busy || undecided > 0) return;
    void answerGate(
      action,
      task,
      {
        decision: "approve",
        delivery: {
          actions: chosen,
          squash: squash && plan.squash !== null,
          findingIds: chosen.includes("pr-review") ? [...picked] : [],
          followUpIndexes: chosen.includes("create-tasks")
            ? [...followUps].sort((a, b) => a - b)
            : [],
          followUpDestinations: chosen.includes("create-tasks")
            ? Object.fromEntries(issuePicks.map((index) => [String(index), "github-issue"]))
            : {},
          approve: chosen.includes("pr-review") && approve,
        },
      },
      reviewing ? "Post review" : "Finish",
    );
  }

  useWindowKeydown(
    (event) => {
      if (event.key !== "Enter" || !isModKey(event) || isTypingTarget(event.target)) return;
      event.preventDefault();
      confirm();
    },
    !busy && undecided === 0,
  );

  function toggle(kind: DeliveryTarget, on: boolean) {
    setTicked((current) =>
      toggleTick(
        current,
        kind,
        on,
        plan.actions.map((a) => a.kind),
      ),
    );
  }

  const offeredFindings = review?.findingIds.length ?? 0;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-3.5 py-3">
        {split && plan.actions.length > 0 && (
          <p className="m-0 px-1 text-muted-foreground">
            Posts the subtasks&apos; pull requests to the issue. Approving finishes this task.
            Untick the comment to finish without posting.
          </p>
        )}
        {plan.actions.length === 0 && (
          <p className="m-0 px-1 text-muted-foreground">
            Wall secure. Nothing leaves. Confirming marks it done.
          </p>
        )}
        {/* Review tasks never offer follow-ups: mirrors delivery's rule for create-tasks (core pipeline/delivery.ts). */}
        {task.mode !== "review" && task.followUps.length === 0 && planListsFollowUps(task.plan) && (
          <p className="m-0 px-1 text-muted-foreground">
            The plan proposed follow-ups but none were returned. See the Summarize output for what
            was dropped.
          </p>
        )}
        {plan.squash && !split && (
          <OutboundAction
            optional
            title={`Squash ${plan.squash.commits} commits into one`}
            target={`onto ${plan.squash.base.slice(0, 12)}, before anything is pushed or merged`}
            body={plan.squash.message}
            checked={squash}
            disabled={busy}
            onChange={setSquash}
          />
        )}
        {plan.actions.map((a) => {
          const copy = deliveryActionCopy(
            a,
            a.kind === "create-tasks" ? followUps.size : picked.size,
            a.kind === "pr-review" && approve,
            a.kind === "create-tasks" ? issuePicks.length : 0,
          );
          return (
            <OutboundAction
              key={a.kind}
              title={copy.title}
              target={copy.target}
              body={copy.body}
              checked={ticked.has(a.kind)}
              completed={done.has(a.kind)}
              disabled={busy}
              onChange={(on) => toggle(a.kind, on)}
            >
              {a.kind === "pr-review" && offeredFindings > 0 && (
                <ReviewFindings
                  task={task}
                  ids={a.findingIds}
                  findings={findings}
                  selected={picked}
                  onChange={setPicked}
                  disabled={busy}
                />
              )}
              {a.kind === "pr-review" && !done.has(a.kind) && (
                <label
                  className={`flex min-w-0 items-start gap-2 text-meta ${busy || !ticked.has(a.kind) ? "opacity-60" : "cursor-pointer"}`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 flex-none"
                    checked={approve}
                    disabled={busy || !ticked.has(a.kind)}
                    onChange={(event) => setApprove(event.target.checked)}
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-foreground">Approve the pull request</span>
                    <span className="text-muted-foreground">
                      Submits the review as an approval instead of a comment.
                    </span>
                  </span>
                </label>
              )}
              {a.kind === "create-tasks" && !done.has(a.kind) && (
                <FollowUpPicks
                  items={a.items}
                  selected={followUps}
                  onChange={setFollowUps}
                  destinations={destinations}
                  onDestinationChange={(index, destination) =>
                    setDestinations((current) => new Map(current).set(index, destination))
                  }
                  disabled={busy}
                />
              )}
            </OutboundAction>
          );
        })}
      </div>
      <div className="flex flex-col gap-2 border-t border-border px-4 pt-3 pb-3.5">
        <Button
          variant="needs"
          className="h-9 justify-center text-body"
          disabled={busy || undecided > 0}
          title={
            undecided > 0 ? "Force fix or ignore each open finding before finishing" : undefined
          }
          onClick={confirm}
        >
          {busy && <SpinnerIcon size="sm" className="animate-spin" />}
          {task.delivering
            ? "Finishing…"
            : action.pending
              ? "Sending…"
              : confirmLabel(chosen.length)}
          {!busy && (
            <Kbd onFill aria-hidden="true">
              {modKeyLabel("↵")}
            </Kbd>
          )}
        </Button>
        {!reviewing && (
          <div className="flex flex-wrap justify-between gap-2">
            {split ? (
              <span />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void answerGate(action, task, { decision: "revise" }, "Back to code review")
                }
              >
                One more fix round
              </Button>
            )}
            {chosen.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void answerGate(
                    action,
                    task,
                    { decision: "approve", delivery: { actions: [], squash: false } },
                    "Keep local",
                  )
                }
              >
                Keep local, mark done
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * CI on the commit the task pushed: each check with its state and link,
 * failing ones first, the token hint if CI can't be read fully, and Fix CI
 * when it failed on a done task.
 */
function CiSection({ task, ci, action }: { task: Task; ci: TaskCi; action: TaskAction }) {
  return (
    <section aria-label="CI" className="flex flex-col gap-2 border-b border-border px-[18px] py-3">
      <span className="flex items-center gap-2">
        <span className="label text-muted-foreground">CI</span>
        <span className="mono text-meta text-faint">{ci.sha.slice(0, 7)}</span>
        <span className="flex-1" />
        <CiBadge ci={ci} />
      </span>
      <CiChecksList checks={ci.checks} />
      {ci.hint && <p className="m-0 text-meta text-muted-foreground">{ci.hint}</p>}
      {ciNeedsYou(task) && (
        <Button
          variant="needs"
          className="h-9 justify-center text-body"
          disabled={action.pending}
          onClick={() => void fixCi(action, task)}
        >
          Fix CI
        </Button>
      )}
    </section>
  );
}

/**
 * The pull request delivery opened, one click away once the task is done,
 * with Fetch comments and fix to run a fix round on its new review comments.
 * That button gives up the magenta to Fix CI when CI failed.
 */
function Delivered({ url, task, action }: { url: string; task: Task; action: TaskAction }) {
  const [fetching, setFetching] = useState(false);

  async function fetchAndFix() {
    setFetching(true);
    try {
      await fixPrComments(action, task);
    } finally {
      setFetching(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 px-4 pt-3 pb-3.5">
      {canFixPrComments(task) && (
        <Button
          variant={ciNeedsYou(task) ? "default" : "needs"}
          className="h-9 justify-center text-body"
          disabled={action.pending}
          onClick={() => void fetchAndFix()}
        >
          {fetching ? "Fetching comments…" : "Fetch comments and fix"}
        </Button>
      )}
      <Button variant="default" asChild className="h-9 justify-center text-body">
        <a href={url} target="_blank" rel="noreferrer">
          Open pull request
        </a>
      </Button>
      <span className="mono truncate text-meta text-muted-foreground" title={url}>
        {url}
      </span>
    </div>
  );
}

/**
 * A posted review's pull request, with Refresh to check whether its head
 * branch moved since the review and, when it did, Re-review to review the
 * new commits. The Refresh result lives only here, so a reload asks again.
 */
export function Reviewed({ task, action }: { task: Task; action: TaskAction }) {
  const [refreshing, setRefreshing] = useState(false);
  const [result, setResult] = useState<PullRequestRefresh | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = task.origin.kind === "github-pr" ? task.origin.url : null;

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      setResult(await refreshPullRequest(task.id));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRefreshing(false);
    }
  }

  const short = (sha: string) => (
    <span className="mono text-foreground-strong">{sha.slice(0, 7)}</span>
  );
  return (
    <div className="flex flex-col gap-2 px-4 pt-3 pb-3.5">
      <span className="label text-muted-foreground">Reviewed</span>
      {result && !result.changed && (
        <p className="m-0 text-meta text-muted-foreground">
          No new commits since the review ({short(result.reviewedSha)})
        </p>
      )}
      {result?.changed && (
        <p className="m-0 text-meta text-foreground">
          New commits since the review ({short(result.reviewedSha)} → {short(result.headSha)})
        </p>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {result?.changed && (
        <Button
          variant="needs"
          className="h-9 justify-center text-body"
          disabled={action.pending || refreshing}
          onClick={() => void reReview(action, task)}
        >
          Re-review
        </Button>
      )}
      <Button
        variant="default"
        className="h-9 justify-center text-body"
        disabled={refreshing || action.pending}
        onClick={() => void refresh()}
      >
        {refreshing ? "Refreshing…" : "Refresh"}
      </Button>
      {url && (
        <>
          <Button variant="default" asChild className="h-9 justify-center text-body">
            <a href={url} target="_blank" rel="noreferrer">
              Open pull request
            </a>
          </Button>
          <span className="mono truncate text-meta text-muted-foreground" title={url}>
            {url}
          </span>
        </>
      )}
    </div>
  );
}

/**
 * Finish: the summary on the left half, and on the right half every outbound
 * action as a pre-ticked checkbox showing exactly what is sent; the halves
 * stack on narrow windows. Nothing leaves the
 * machine until the user confirms here. Once done, a delivered pull request
 * stays linked from the same panel, with Fetch comments and fix for its
 * review comments, and CI on the pushed commit shows there with Fix CI when
 * it failed. A posted review links its pull request, with Refresh and
 * Re-review for the commits pushed since.
 */
export function FinishPanel({
  task,
  data,
  action,
  onOpenFindings,
}: {
  task: Task;
  data: TaskData;
  action: TaskAction;
  /** Switches to the Findings tab, where undecided findings are decided. */
  onOpenFindings?: () => void;
}) {
  const atGate = task.status === "needs-you" && (task.gate === "finish" || isReviewTriage(task));
  // A work task finishes only once every Medium-or-worse finding is decided.
  const undecided =
    atGate && task.mode !== "review"
      ? undecidedFindings(task.gate, data.visibleFindings).length
      : 0;
  const plan = useQuery({ ...taskDeliveryQuery(task.id), enabled: atGate });
  const resolving =
    data.deliveryStep?.status === "running" ? data.deliveryConflicts.at(-1) : undefined;
  const delivered = task.status === "done" ? data.pullRequestUrl : undefined;
  const reviewed = canReReview(task);
  // The review picks outlive the Outbound remount each plan refetch causes.
  const picks = useRef<(ReviewPicks & { taskId: string }) | null>(null);
  const taskId = task.id;
  const loadPicks = useCallback(
    () => (picks.current?.taskId === taskId ? picks.current : undefined),
    [taskId],
  );
  const savePicks = useCallback(
    (next: ReviewPicks) => {
      picks.current = { taskId, ...next };
    },
    [taskId],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-wrap">
      <Summary task={task} data={data} />
      {(atGate || delivered || reviewed || task.ci) && (
        <aside
          aria-label="Outbound actions"
          className="flex h-full min-w-0 flex-[1_1_420px] flex-col border-l border-border bg-sidebar/40"
        >
          <div className="flex flex-col gap-1 border-b border-border px-[18px] pt-3.5 pb-3">
            <span className="flex items-center gap-2">
              <WallIcon size="lg" className="text-magenta" />
              <span className="label text-magenta">
                {atGate ? "Outbound · crosses the wall" : "Outbound · crossed the wall"}
              </span>
            </span>
            <span className="text-[12.5px] text-foreground">
              {atGate
                ? "Nothing leaves this machine until you confirm. Untick anything you want to keep local."
                : reviewed
                  ? "Review posted. Refresh to check the pull request for new commits."
                  : delivered
                    ? "Delivered. The pull request is linked below."
                    : "Delivered. CI on the pushed commit is below."}
            </span>
          </div>
          {atGate && ranUnrestricted(data.steps) && (
            <p
              role="alert"
              className="m-0 flex items-start gap-2 border-b border-border px-[18px] py-2.5 text-[12.5px] text-failed"
            >
              <WarnIcon size="sm" className="mt-[3px] flex-none" />
              <span>
                Agents ran Unrestricted and may already have pushed or changed remotes. Check the
                remote before confirming.
              </span>
            </p>
          )}
          {undecided > 0 && (
            <p
              role="alert"
              className="m-0 flex items-start gap-2 border-b border-border px-[18px] py-2.5 text-[12.5px] text-needs"
            >
              <WarnIcon size="sm" className="mt-[3px] flex-none" />
              <span>
                {undecided} {undecided === 1 ? "finding still needs" : "findings still need"} your
                decision. Force fix or ignore {undecided === 1 ? "it" : "each one"} in{" "}
                {onOpenFindings ? (
                  <button
                    type="button"
                    onClick={onOpenFindings}
                    className="cursor-pointer bg-transparent p-0 font-medium text-needs underline underline-offset-2"
                  >
                    Findings
                  </button>
                ) : (
                  "Findings"
                )}{" "}
                before finishing.
              </span>
            </p>
          )}
          {task.ci && <CiSection task={task} ci={task.ci} action={action} />}
          {!atGate && delivered && <Delivered url={delivered} task={task} action={action} />}
          {!atGate && reviewed && <Reviewed key={task.id} task={task} action={action} />}
          {atGate && resolving && (
            <p
              role="status"
              className="m-0 border-b border-magenta/45 bg-needs-wash px-[18px] py-2.5 text-[12.5px] text-needs"
            >
              Rebasing <span className="mono">{resolving.branch}</span> onto{" "}
              <span className="mono">{resolving.into}</span> hit conflicts in{" "}
              <span className="mono">{resolving.files.join(", ")}</span>. The implementer is
              resolving them; the merge continues on its own.
            </p>
          )}
          {!atGate ? null : plan.isPending ? (
            <p className="m-0 px-[18px] py-3 text-muted-foreground">Working out what to send…</p>
          ) : plan.isError ? (
            <div className="flex flex-col items-start gap-2 px-[18px] py-3">
              <ErrorText className="text-body">{plan.error.message}</ErrorText>
              <Button size="sm" onClick={() => void plan.refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            <Outbound
              key={JSON.stringify(plan.data)}
              task={task}
              plan={plan.data}
              findings={data.findings.data ?? []}
              action={action}
              loadPicks={loadPicks}
              onPicksChange={savePicks}
              undecided={undecided}
            />
          )}
        </aside>
      )}
    </div>
  );
}
