import {
  DEFAULT_EXPLORATION_TITLE,
  MAX_TITLE_CHARS,
  type Exploration,
  type ExplorationIssue,
  type ExplorationPatch,
  type RepoView,
} from "@blackwall/shared";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ApiError, deleteExploration, markExplorationRead, updateExploration } from "../api";
import { ChatComposer } from "../components/chat/ChatComposer";
import { ChatBusyLine, ChatLog, ClearChatDialog } from "../components/chat/ChatLog";
import { useChatConversation } from "../components/chat/use-chat-conversation";
import { AttachIssueDialog } from "../components/AttachIssueDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { SidebarColumn } from "../components/ModeSwitch";
import { CloseIcon, IssueIcon, PlusIcon, StarIcon, TrashIcon } from "../components/icons";
import { Button } from "../components/ui/button";
import { ErrorText } from "../components/ui/field";
import { Kbd } from "../components/ui/kbd";
import { MultiSelectMenu } from "../components/ui/multi-select-menu";
import {
  defaultStartScope,
  discoverSearch,
  explorationDot,
  explorationIssueKey,
  explorationOfSearch,
  liveScopeRepos,
  lockedScopeReason,
  NEW_EXPLORATION,
  onComposerFocusRequest,
  requestComposerFocus,
  setLastExploration,
  takeComposerFocusRequest,
} from "../discover";
import { isPlainKey, isTypingTarget, useWindowKeydown } from "../keyboard";
import { cn } from "../lib/utils";
import { explorationsQuery, queryKeys, reposQuery } from "../query";
import { useSelectedRepoId } from "../selected-repo";
import { errorMessage } from "../settings-forms";
import { useTopBarSlot } from "../topbar-slot";

const DISCOVER_INPUT_ID = "discover-input";
const NO_LIVE_REPO_REASON = "Add a repo to keep exploring.";
const EMPTY_SCOPE_REASON = "Pick at least one repo to start exploring.";
/**
 * The conversation spans the pane so the log scrolls at its edge; its text, busy line and
 * composer follow the 880px reading column (`--bw-chat-column`, see styles.css).
 */
const conversationColumn = "flex min-h-0 w-full flex-1 flex-col [--bw-chat-column:880px]";

/**
 * Discover: a conversation-first workspace over saved explorations, each about a set of repos.
 * Mounted once first opened and kept while Work shows (router.tsx), so the open exploration, its
 * scroll and drafts survive a switch. `active` is whether Discover is the mode showing; while
 * hidden it keeps showing the exploration it last showed.
 */
export function Discover({ active }: { active: boolean }) {
  const navigate = useNavigate();
  const search = useRouterState({ select: (s) => s.location.search });
  const fromSearch = explorationOfSearch(search);
  const [shown, setShown] = useState(fromSearch);
  if (active && fromSearch !== shown) setShown(fromSearch);
  const explorations = useQuery(explorationsQuery);
  // The start state's scope, kept while Discover is mounted; null follows Work's selected repo.
  const [startScope, setStartScope] = useState<string[] | null>(null);

  useEffect(() => {
    if (active) setLastExploration(shown);
  }, [active, shown]);

  function openStart() {
    requestComposerFocus(NEW_EXPLORATION);
    void navigate({ to: ".", search: (prev: object) => discoverSearch(prev, undefined) });
  }

  useWindowKeydown((event) => {
    if (!isPlainKey(event) || isTypingTarget(event.target)) return;
    if (event.key.toLowerCase() !== "n" || document.querySelector("[role=dialog]")) return;
    event.preventDefault();
    openStart();
  });

  return (
    <main aria-labelledby="discover-heading" className="flex h-full min-h-0 bg-background">
      <h1 id="discover-heading" className="sr-only">
        Discover
      </h1>
      <ExplorationList
        explorations={explorations}
        openId={shown}
        active={active}
        onNew={openStart}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {shown === undefined ? (
          <StartState
            active={active}
            scope={startScope}
            onScopeChange={setStartScope}
            onCreated={() => setStartScope(null)}
          />
        ) : (
          <ExplorationView key={shown} id={shown} active={active} />
        )}
      </div>
    </main>
  );
}

function ExplorationList({
  explorations,
  openId,
  active,
  onNew,
}: {
  explorations: UseQueryResult<Exploration[]>;
  openId: string | undefined;
  active: boolean;
  onNew: () => void;
}) {
  const repos = useQuery(reposQuery);
  return (
    <SidebarColumn>
      <nav aria-label="Explorations" className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-border py-3 pr-3 pl-3.5">
          <h2 className="m-0 min-w-0 flex-1 text-label text-muted-foreground uppercase">
            Explorations
          </h2>
          <Button variant="primary" onClick={onNew}>
            <PlusIcon />
            New exploration
            <Kbd onFill aria-hidden="true">
              N
            </Kbd>
          </Button>
        </div>
        {explorations.isPending ? (
          <EmptyState key="loading" role="status" title="Pulling explorations…" />
        ) : explorations.isError ? (
          <EmptyState
            key="error"
            role="alert"
            title="Could not load explorations"
            onRetry={() => void explorations.refetch()}
          >
            {explorations.error.message}
          </EmptyState>
        ) : explorations.data.length === 0 ? (
          <EmptyState key="empty" title="Nothing explored yet. Start with a question." />
        ) : (
          <ul className="m-0 min-h-0 flex-1 list-none overflow-auto p-1.5">
            {explorations.data.map((exploration) => {
              const open = exploration.id === openId;
              const dot = explorationDot(exploration, open && active);
              const names = liveScopeRepos(exploration.repoIds, repos.data).map((r) => r.name);
              return (
                <li key={exploration.id}>
                  <Link
                    to="."
                    search={(prev: object) => discoverSearch(prev, exploration.id)}
                    aria-current={open ? "page" : undefined}
                    className="bw-chamfer flex min-w-0 flex-col gap-0.5 px-2.5 py-2 text-body text-foreground no-underline [--bw-chamfer-line:transparent] hover:bg-muted hover:no-underline aria-[current=page]:bg-muted aria-[current=page]:text-foreground-strong aria-[current=page]:[--bw-chamfer-line:var(--border-strong)]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {exploration.title}
                      </span>
                      {dot === "working" && (
                        <>
                          <span
                            aria-hidden="true"
                            className="size-1.5 flex-none rounded-full bg-running animate-pulse-running"
                          />
                          <span className="sr-only">, answering</span>
                        </>
                      )}
                      {dot === "unread" && (
                        <>
                          <span
                            aria-hidden="true"
                            className="size-1.5 flex-none rounded-full bg-needs animate-blink-needs"
                          />
                          <span className="sr-only">, new reply</span>
                        </>
                      )}
                    </span>
                    {names.length > 0 && (
                      <span className="mono truncate text-[11.5px] text-muted-foreground">
                        {names.join(" · ")}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </nav>
    </SidebarColumn>
  );
}

/**
 * The repos an exploration covers, as chips (home first), and the Edit scope menu, on one row in
 * the TopBar: the chips clip (all named in their title), never the label or the menu. The last
 * repo cannot be unticked; unticking home makes the next picked repo home.
 */
function ExplorationScope({
  value,
  onChange,
  repos,
}: {
  value: readonly string[];
  onChange: (repoIds: string[]) => void;
  repos: readonly RepoView[] | undefined;
}) {
  const usable = (repos ?? []).filter((r) => r.exists);
  const names = value.map((id) => repos?.find((r) => r.id === id)?.name ?? "Removed repo");
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="label shrink-0 text-muted-foreground">Scope</span>
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden" title={names.join(", ")}>
        {value.map((id, i) => {
          const repo = repos?.find((r) => r.id === id);
          return (
            <span
              key={id}
              className={cn(
                "bw-chamfer bw-chamfer-pill mono inline-flex h-6 shrink-0 items-center gap-1.5 bg-muted px-2 text-[12px] text-foreground [--bw-chamfer-line:var(--border)]",
                !repo && "text-muted-foreground line-through",
              )}
            >
              {repo?.name ?? "Removed repo"}
              {i === 0 && (
                <span className="text-label font-semibold text-primary uppercase">home</span>
              )}
            </span>
          );
        })}
      </span>
      <MultiSelectMenu
        options={usable}
        value={value}
        onChange={onChange}
        optionText={(r) => r.name}
        renderOption={(r) => (
          <>
            {r.favorite && <StarIcon size="sm" className="fill-current text-primary" />}
            <span className="truncate">{r.name}</span>
          </>
        )}
        trailing={(r) =>
          value[0] === r.id ? (
            <span className="text-label font-semibold text-primary uppercase">home</span>
          ) : null
        }
        lockedReason={(r) => lockedScopeReason(value, r.id)}
        triggerText="Edit scope"
        filterPlaceholder="Filter repos"
        className="h-6 w-auto shrink-0 text-meta"
      />
    </div>
  );
}

/** {@link ExplorationScope} in the TopBar's slot, only while Discover shows. */
function TopBarScope({
  active,
  ...scope
}: { active: boolean } & Parameters<typeof ExplorationScope>[0]) {
  const slot = useTopBarSlot();
  return active && slot ? createPortal(<ExplorationScope {...scope} />, slot) : null;
}

/** Focuses `textarea` when a composer focus request for `target` comes, now or later. */
function useComposerFocus(target: string, textarea: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    const take = () => {
      if (takeComposerFocusRequest(target)) textarea.current?.focus();
    };
    take();
    return onComposerFocusRequest(take);
  }, [target, textarea]);
}

/** A new exploration: pick the scope and ask the first question, which creates it. */
function StartState({
  active,
  scope,
  onScopeChange,
  onCreated,
}: {
  active: boolean;
  scope: string[] | null;
  onScopeChange: (scope: string[]) => void;
  onCreated: () => void;
}) {
  const navigate = useNavigate();
  const repos = useQuery(reposQuery);
  const selected = useSelectedRepoId();
  const value = scope ?? defaultStartScope(selected, repos.data);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const conversation = useChatConversation({
    kind: "new-exploration",
    repoIds: value,
    onCreated: (exploration) => {
      onCreated();
      requestComposerFocus(exploration.id);
      void navigate({ to: ".", search: (prev: object) => discoverSearch(prev, exploration.id) });
    },
  });
  useComposerFocus(NEW_EXPLORATION, textarea);

  return (
    <>
      <header className="flex flex-none flex-col gap-2 border-b border-border px-5 pt-3 pb-2.5">
        <h2 className="m-0 text-[15px] font-semibold text-foreground-strong">
          {DEFAULT_EXPLORATION_TITLE}
        </h2>
        <TopBarScope active={active} value={value} onChange={onScopeChange} repos={repos.data} />
      </header>
      <div className={conversationColumn}>
        <EmptyState title="What do you want to explore?">
          Ask about code, architecture or issues across the repos in scope. Ask for a diagram to see
          it drawn.
        </EmptyState>
        <ChatComposer
          conversation={conversation}
          inputId={DISCOVER_INPUT_ID}
          label="First question of the exploration"
          placeholder="What do you want to explore?"
          textareaRef={textarea}
          disabledReason={value.length === 0 ? EMPTY_SCOPE_REASON : null}
        />
      </div>
    </>
  );
}

/** One exploration: its title, Clear and Delete, then the conversation; its scope goes in the TopBar. */
function ExplorationView({ id, active }: { id: string; active: boolean }) {
  const explorations = useQuery(explorationsQuery);
  const exploration = explorations.data?.find((e) => e.id === id);

  if (explorations.isPending) {
    return (
      <EmptyState key="loading" role="status" title="Pulling explorations…" className="h-full" />
    );
  }
  if (explorations.isError) {
    return (
      <EmptyState
        key="error"
        role="alert"
        title="Could not load explorations"
        className="h-full"
        onRetry={() => void explorations.refetch()}
      >
        {explorations.error.message}
      </EmptyState>
    );
  }
  if (!exploration) return <ExplorationNotFound />;
  return <ExplorationConversation exploration={exploration} active={active} />;
}

function ExplorationNotFound() {
  return (
    <EmptyState key="not-found" title="Exploration not found" className="h-full">
      It may have been deleted.{" "}
      <Link to="." search={(prev: object) => discoverSearch(prev, undefined)}>
        Start a new exploration
      </Link>
    </EmptyState>
  );
}

function ExplorationConversation({
  exploration,
  active,
}: {
  exploration: Exploration;
  active: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const repos = useQuery(reposQuery);
  const conversation = useChatConversation({
    kind: "exploration",
    explorationId: exploration.id,
    repoIds: exploration.repoIds,
  });
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const { canClear, sending, clear, chat } = conversation;
  useComposerFocus(exploration.id, textarea);

  // Looking at it reads it: on open, and on switching back to Discover onto it.
  const unread = exploration.unread;
  useEffect(() => {
    if (!active || !unread) return;
    const id = exploration.id;
    queryClient.setQueryData<Exploration[]>(queryKeys.explorations, (list) =>
      list?.map((e) => (e.id === id ? { ...e, unread: false } : e)),
    );
    markExplorationRead(id).catch(
      () => void queryClient.invalidateQueries({ queryKey: queryKeys.explorations }),
    );
  }, [active, unread, exploration.id, queryClient]);

  /**
   * Not optimistic: the controls show the cached value until the server took the change.
   * Resolves to the error text when it failed, else null.
   */
  async function save(change: ExplorationPatch, failure: string): Promise<string | null> {
    try {
      const next = await updateExploration(exploration.id, change);
      queryClient.setQueryData<Exploration[]>(queryKeys.explorations, (list) =>
        list?.map((e) => (e.id === next.id ? next : e)),
      );
      return null;
    } catch (cause) {
      return `${failure}: ${errorMessage(cause)}`;
    }
  }

  /** {@link save}, showing a failure under the header. */
  async function patch(change: ExplorationPatch, failure: string): Promise<boolean> {
    setHeaderError(null);
    const error = await save(change, failure);
    setHeaderError(error);
    return error === null;
  }

  if (chat.isError && chat.error instanceof ApiError && chat.error.status === 404) {
    return <ExplorationNotFound />;
  }

  const live = liveScopeRepos(exploration.repoIds, repos.data);
  const noLiveRepo = repos.data !== undefined && live.length === 0;

  return (
    <>
      <header className="flex flex-none flex-col gap-2 border-b border-border px-5 pt-3 pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <TitleInput
            key={exploration.title}
            title={exploration.title}
            onSave={(title) => patch({ title }, "Could not rename")}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={!canClear || sending}
            onClick={() => void clear()}
          >
            Clear
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={live.length === 0}
            onClick={() => setAttaching(true)}
          >
            <IssueIcon size="sm" />
            Attach issue
          </Button>
          <Button variant="destructive-ghost" size="sm" onClick={() => setDeleting(true)}>
            <TrashIcon size="sm" />
            Delete
          </Button>
        </div>
        <TopBarScope
          active={active}
          value={exploration.repoIds}
          onChange={(repoIds) => void patch({ repoIds }, "Could not change the scope")}
          repos={repos.data}
        />
        {exploration.issue && (
          <AttachedIssue
            issue={exploration.issue}
            onRemove={() => void patch({ issue: null }, "Could not remove the issue")}
          />
        )}
        {headerError && <ErrorText>{headerError}</ErrorText>}
      </header>
      <div className={conversationColumn}>
        <ChatLog conversation={conversation} label="Exploration messages" />
        <ChatBusyLine conversation={conversation} />
        <ChatComposer
          conversation={conversation}
          inputId={DISCOVER_INPUT_ID}
          label="Message to the exploration"
          placeholder="Ask a follow-up, or for a diagram… /clear starts over."
          textareaRef={textarea}
          disabledReason={noLiveRepo ? NO_LIVE_REPO_REASON : null}
        />
      </div>
      <ClearChatDialog conversation={conversation} textareaRef={textarea} />
      {attaching && (
        <AttachIssueDialog
          repos={live}
          onAttach={(issue) => save({ issue }, "Could not attach the issue")}
          onClose={() => setAttaching(false)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete this exploration?"
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteExploration(exploration.id);
            queryClient.setQueryData<Exploration[]>(queryKeys.explorations, (list) =>
              list?.filter((e) => e.id !== exploration.id),
            );
            requestComposerFocus(NEW_EXPLORATION);
            void navigate({
              to: ".",
              search: (prev: object) => discoverSearch(prev, undefined),
              replace: true,
            });
          }}
          onClose={() => setDeleting(false)}
        >
          {exploration.title} and its conversation are deleted. An answer in progress is stopped.
        </ConfirmDialog>
      )}
    </>
  );
}

/** The issue pinned to an exploration: its key and title, linking to it, and a remove button. */
function AttachedIssue({ issue, onRemove }: { issue: ExplorationIssue; onRemove: () => void }) {
  const key = explorationIssueKey(issue);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="label text-muted-foreground">Issue</span>
      <span className="bw-chamfer bw-chamfer-pill inline-flex h-6 min-w-0 items-center gap-1.5 bg-muted pr-0.5 pl-2 text-[12px] text-foreground [--bw-chamfer-line:var(--border)]">
        <a
          href={issue.url}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 items-center gap-1.5 text-foreground no-underline hover:underline"
        >
          <span className="mono shrink-0 text-muted-foreground">{key}</span>
          <span className="max-w-[420px] truncate">{issue.title}</span>
        </a>
        <button
          type="button"
          aria-label={`Remove ${key} from the exploration`}
          title="Remove issue"
          onClick={onRemove}
          className="inline-flex size-5 items-center justify-center text-muted-foreground hover:text-foreground-strong"
        >
          <CloseIcon size="sm" />
        </button>
      </span>
    </div>
  );
}

/**
 * The exploration's title, always editable. Enter or leaving the field saves a changed title;
 * Escape puts back the saved one; an empty title is never sent and reverts.
 */
function TitleInput({
  title,
  onSave,
}: {
  title: string;
  /** Resolves false when the rename failed; the saved title then comes back. */
  onSave: (title: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState(title);

  function commit() {
    const next = value.trim();
    if (next === "" || next === title) {
      setValue(title);
      return;
    }
    void onSave(next).then((saved) => {
      if (!saved) setValue(title);
    });
  }

  return (
    <>
      <input
        aria-label="Exploration title"
        maxLength={MAX_TITLE_CHARS}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setValue(title);
            // Blurring after the revert renders, so the blur does not save the edit.
            const input = event.currentTarget;
            requestAnimationFrame(() => input.blur());
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold text-foreground-strong outline-none focus-visible:shadow-[inset_0_-1px_0_var(--border-strong)]"
      />
    </>
  );
}
