import { CHAT_CLEAR_COMMAND } from "@blackwall/shared";
import type { RefObject } from "react";
import { ConfirmDialog } from "../ConfirmDialog";
import { EmptyState } from "../EmptyState";
import { DraftMessage, MessageItem } from "./ChatMessages";
import type { ChatConversation } from "./use-chat-conversation";

/**
 * A chat's messages, following new ones unless the user scrolled up; or its loading or error
 * state. The log scrolls at its pane's full width; its content follows `--bw-chat-column` when
 * the host sets one (`.bw-chat-column` / `.bw-chat-prose` in styles.css).
 */
export function ChatLog({
  conversation,
  label,
}: {
  conversation: ChatConversation;
  /** The log's accessible name; distinct when the side panel and a task channel both show. */
  label: string;
}) {
  const { chat, log, end, onScroll, messages, busy, liveDraft, count, fade, onGrow } = conversation;
  const { target, repoId, taskId, scopeRepoIds, repoTasks, needsId, subject } = conversation;

  if (chat.isPending) return <EmptyState key="loading" role="status" title="Opening channel…" />;
  if (chat.isError) {
    return (
      <EmptyState
        key="error"
        role="alert"
        title="Could not load the chat"
        onRetry={() => void chat.refetch()}
      >
        {chat.error.message}
      </EmptyState>
    );
  }
  return (
    <div
      ref={log}
      role="log"
      aria-live="polite"
      aria-label={label}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 py-3"
      onScroll={onScroll}
    >
      {count === 0 && !busy && liveDraft === null && (
        <p className="bw-chat-column m-0 text-meta text-muted-foreground">
          Channel open. Ask about{" "}
          {subject.kind === "repo" ? `this ${taskId ? "task" : "repo"}` : "the repos in scope"}.
          Proposed actions wait for you to apply them.
        </p>
      )}
      {target !== null &&
        messages?.map((message) => (
          <MessageItem
            key={message.id}
            message={message}
            target={target}
            repoId={repoId}
            scopeRepoIds={subject.kind === "exploration" ? scopeRepoIds : undefined}
            tasks={repoTasks}
            needsId={needsId}
            fadeIn={fade?.fading.has(message.id) ?? false}
            streamFrom={fade?.streamFrom.get(message.id) ?? null}
            onGrow={onGrow}
          />
        ))}
      {liveDraft !== null && (
        <DraftMessage text={liveDraft} from={fade?.draftFrom ?? 0} onGrow={onGrow} />
      )}
      <div ref={end} />
    </div>
  );
}

/** The busy activity line while the chat answers, and its screen reader status. */
export function ChatBusyLine({ conversation }: { conversation: ChatConversation }) {
  const { busy, flavour } = conversation;
  return (
    <>
      {busy && (
        <div
          className="flex-none border-t border-border px-4 py-1.5 text-meta text-cyan"
          aria-hidden="true"
        >
          <div className="bw-chat-column flex items-center gap-2">
            <span
              className="size-1.5 flex-none rounded-full bg-running animate-pulse-running"
              aria-hidden="true"
            />
            <span className="mono min-w-0 truncate">{flavour}</span>
          </div>
        </div>
      )}
      <div role="status" className="sr-only">
        {busy ? "Thinking…" : ""}
      </div>
    </>
  );
}

/** Asks before clearing a chat that is still answering, since clearing stops the answer. */
export function ClearChatDialog({
  conversation,
  textareaRef,
}: {
  conversation: ChatConversation;
  /** Focused again when the dialog closes. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { confirmClear, setConfirmClear, post, clearDraft } = conversation;
  if (!confirmClear) return null;
  return (
    <ConfirmDialog
      title="Stop and clear the chat?"
      confirmLabel="Stop and clear"
      confirmVariant="destructive"
      onConfirm={async () => {
        await post(CHAT_CLEAR_COMMAND);
        if (confirmClear.fromDraft) clearDraft();
      }}
      onClose={() => setConfirmClear(null)}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        textareaRef.current?.focus();
      }}
    >
      The answer in progress is stopped and the conversation is dropped.
    </ConfirmDialog>
  );
}
