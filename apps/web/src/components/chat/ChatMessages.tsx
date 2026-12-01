import type { ChatMessage, ChatState, Task } from "@blackwall/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { addChatAction, type ChatTarget } from "../../api";
import { canTurnIntoTask, turnIntoTaskProposal } from "../../chat";
import { cn } from "../../lib/utils";
import { chatKeyOf } from "../../query";
import { errorMessage } from "../../settings-forms";
import { Markdown } from "../Markdown";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { useChatStream } from "../use-chat-stream";
import { ActionCard } from "./ActionCards";

/**
 * The reply as the agent writes it, revealed word by word. Hidden from screen readers: the log
 * announces the final reply once instead of every chunk.
 */
export function DraftMessage({
  text,
  from,
  onGrow,
}: {
  text: string;
  /** How much shows at once when the bubble mounts. */
  from: number;
  onGrow: () => void;
}) {
  const [initial] = useState(from);
  const frame = useChatStream(text, { from: initial, play: true });
  const shown = frame ?? text;
  useEffect(() => onGrow(), [shown, onGrow]);
  return (
    <div aria-hidden="true" className="flex min-w-0 flex-col gap-2">
      <Markdown
        className="bw-chat-prose break-words"
        illustrations
        illustrationControls={false}
        onIllustrationResize={onGrow}
      >
        {shown}
      </Markdown>
    </div>
  );
}

export function MessageItem({
  message,
  target,
  repoId,
  scopeRepoIds,
  tasks,
  needsId,
  fadeIn,
  streamFrom,
  onGrow,
}: {
  message: ChatMessage;
  /** The conversation the message is in. */
  target: ChatTarget;
  /** The conversation's repo: the repo's or task's, or an exploration's home. */
  repoId: string;
  /** An exploration's repos, home first; undefined for a repo or task chat. */
  scopeRepoIds?: readonly string[] | undefined;
  tasks: readonly Task[];
  needsId: string | null;
  fadeIn: boolean;
  /** For a fresh assistant reply, where its reveal starts; null shows it at once. */
  streamFrom: number | null;
  onGrow: () => void;
}) {
  const fade = fadeIn && "animate-fade-in";
  switch (message.role) {
    case "user":
      return (
        <div className="bw-chat-column flex flex-col">
          <div
            className={cn(
              "bw-chamfer max-w-[85%] self-end bg-muted px-3 py-2 text-body break-words whitespace-pre-wrap text-foreground-strong [--bw-chamfer-line:transparent]",
              fade,
            )}
          >
            <span className="sr-only">You: </span>
            {message.text}
          </div>
        </div>
      );
    case "error":
      return (
        <p className={cn("bw-chat-column m-0 text-body break-words text-destructive", fade)}>
          <span className="font-semibold">Error: </span>
          {message.text}
        </p>
      );
    case "assistant":
      return (
        <AssistantMessage
          message={message}
          target={target}
          repoId={repoId}
          scopeRepoIds={scopeRepoIds}
          tasks={tasks}
          needsId={needsId}
          streamFrom={streamFrom}
          onGrow={onGrow}
        />
      );
  }
}

/**
 * An assistant reply and its action cards. A fresh one reveals word by word from `streamFrom`;
 * meanwhile screen readers get the full reply once, and the cards and illustration controls
 * (Source, See full size) wait until it is all out, so no hidden copy holds a focusable control.
 * Text and cards follow the reading column; illustrations span the log.
 */
function AssistantMessage({
  message,
  target,
  repoId,
  scopeRepoIds,
  tasks,
  needsId,
  streamFrom,
  onGrow,
}: {
  message: ChatMessage;
  target: ChatTarget;
  repoId: string;
  scopeRepoIds: readonly string[] | undefined;
  tasks: readonly Task[];
  needsId: string | null;
  streamFrom: number | null;
  onGrow: () => void;
}) {
  const frame = useChatStream(message.text, { from: streamFrom ?? 0, play: streamFrom !== null });
  useEffect(() => onGrow(), [frame, onGrow]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {frame !== null && (
        <div aria-hidden="true">
          <Markdown
            className="bw-chat-prose break-words"
            illustrations
            illustrationControls={false}
            onIllustrationResize={onGrow}
          >
            {frame}
          </Markdown>
        </div>
      )}
      <Markdown
        className={cn("bw-chat-prose break-words", frame !== null && "sr-only")}
        illustrations
        illustrationControls={frame === null}
        onIllustrationResize={onGrow}
      >
        {message.text}
      </Markdown>
      {frame === null && (message.actions.length > 0 || canTurnIntoTask(message)) && (
        <div className="bw-chat-column flex flex-col gap-2">
          {message.actions.map((action) => (
            <ActionCard
              key={action.id}
              action={action}
              target={target}
              repoId={repoId}
              tasks={tasks}
              needs={action.id === needsId}
            />
          ))}
          {canTurnIntoTask(message) && (
            <TurnIntoTaskButton message={message} target={target} scopeRepoIds={scopeRepoIds} />
          )}
        </div>
      )}
    </div>
  );
}

/** Adds a pre-filled `create-task` card to an assistant reply; the card applies like any other. */
function TurnIntoTaskButton({
  message,
  target,
  scopeRepoIds,
}: {
  message: ChatMessage;
  target: ChatTarget;
  /** An exploration's repos: the task goes to home and reads the others. */
  scopeRepoIds: readonly string[] | undefined;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    const proposal = turnIntoTaskProposal(message, scopeRepoIds);
    if (!proposal) return;
    setPending(true);
    setError(null);
    try {
      const next = await addChatAction(target, message.id, proposal);
      queryClient.setQueryData<ChatState>(chatKeyOf(target), next);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1 self-start">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => void onClick()}>
        {pending ? "Adding…" : "Turn into task"}
      </Button>
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
