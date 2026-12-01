import { CHAT_CLEAR_COMMAND, type ChatState, type Exploration } from "@blackwall/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, createExploration, sendChat, type ChatTarget } from "../../api";
import { canSendChat, clearNeedsConfirm, freshIds, isClearCommand, needsCardId } from "../../chat";
import { commonPrefixLength } from "../../chat-stream";
import { useDraft } from "../../drafts";
import { chatKeyOf, chatQuery, queryKeys, tasksQuery } from "../../query";
import { errorMessage } from "../../settings-forms";
import { useChatFlavour } from "../use-chat-flavour";

/** Within this many px of the bottom, the log follows new messages. */
const FOLLOW_SLACK_PX = 24;

/**
 * Which messages fade in: those appended after the chat first rendered with data. Fresh assistant
 * replies reveal instead, from `streamFrom`: where the draft shown before them stopped.
 */
export interface FadeState {
  seen: ReadonlySet<string>;
  fading: ReadonlySet<string>;
  streamFrom: ReadonlyMap<string, number>;
  /** The streamed draft as last shown, for the reply that replaces it. */
  lastDraft: string | null;
  /** How much of a draft shows at once: all of one already streaming when the chat loaded. */
  draftFrom: number;
}

export type ChatConversation = ReturnType<typeof useChatConversation>;

/** The message a first send gets when a picked repo is gone. */
export const REPO_REMOVED_MESSAGE = "A picked repo was removed. Edit the scope and send again.";

/**
 * Which conversation: a repo's chat (a task's own with `taskId`), a Discover exploration's, or the
 * exploration the first send starts (`new-exploration`), which has no conversation yet.
 */
export type ChatSubject =
  | { kind: "repo"; repoId: string; taskId?: string | undefined }
  | { kind: "exploration"; explorationId: string; repoIds: readonly string[] }
  | {
      kind: "new-exploration";
      repoIds: readonly string[];
      onCreated: (exploration: Exploration) => void;
    };

/** The conversation's API target; null before a new exploration exists. */
export function chatTargetOf(subject: ChatSubject): ChatTarget | null {
  switch (subject.kind) {
    case "repo":
      return { repoId: subject.repoId, taskId: subject.taskId };
    case "exploration":
      return { explorationId: subject.explorationId };
    case "new-exploration":
      return null;
  }
}

/** The key the composer's draft is kept under. */
export function chatDraftKey(subject: ChatSubject): string {
  switch (subject.kind) {
    case "repo":
      return subject.taskId ? `task:${subject.taskId}:chat` : `repo:${subject.repoId}:chat`;
    case "exploration":
      return `exploration:${subject.explorationId}:chat`;
    case "new-exploration":
      return "discover:new:chat";
  }
}

/**
 * One chat's state, shared by the side panel's repo chat, a task page's task channel and
 * Discover's explorations: the conversation, its draft, sending and clearing, and the log's fade
 * and follow state.
 */
export function useChatConversation(subject: ChatSubject) {
  const queryClient = useQueryClient();
  const target = chatTargetOf(subject);
  // A new exploration has nothing to load: the query stays off, under a key never written.
  const chat = useQuery({
    ...chatQuery(target ?? { explorationId: "" }),
    enabled: target !== null,
  });
  const tasks = useQuery(tasksQuery);
  /** The repo the conversation answers in: the repo's, or an exploration's home. */
  const repoId = subject.kind === "repo" ? subject.repoId : (subject.repoIds[0] ?? "");
  const taskId = subject.kind === "repo" ? subject.taskId : undefined;
  const scopeRepoIds: readonly string[] =
    subject.kind === "repo" ? [subject.repoId] : subject.repoIds;
  const repoTasks = (tasks.data ?? []).filter((t) => scopeRepoIds.includes(t.repoId));
  const [draft, setDraft, clearDraft] = useDraft(chatDraftKey(subject));
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  /** Set while the Stop and clear dialog is open; `fromDraft` when `/clear` was typed. */
  const [confirmClear, setConfirmClear] = useState<{ fromDraft: boolean } | null>(null);
  const [fade, setFade] = useState<FadeState | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  const state = chat.data;
  const messages = state?.messages;
  const busy = state?.busy ?? false;
  const liveDraft = state?.draft ?? null;

  // Seed the seen ids on the first render with data, so history shows without fading.
  if (messages) {
    if (fade === null) {
      setFade({
        seen: new Set(messages.map((m) => m.id)),
        fading: new Set(),
        streamFrom: new Map(),
        lastDraft: liveDraft,
        draftFrom: liveDraft?.length ?? 0,
      });
    } else {
      const fresh = freshIds(messages, fade.seen);
      if (fresh.length > 0) {
        const streamFrom = new Map(fade.streamFrom);
        for (const m of messages) {
          if (m.role !== "assistant" || !fresh.includes(m.id)) continue;
          streamFrom.set(m.id, fade.lastDraft ? commonPrefixLength(fade.lastDraft, m.text) : 0);
        }
        setFade({
          seen: new Set([...fade.seen, ...fresh]),
          fading: new Set([...fade.fading, ...fresh]),
          streamFrom,
          lastDraft: liveDraft,
          draftFrom: 0,
        });
      } else if (liveDraft !== fade.lastDraft) {
        setFade({ ...fade, lastDraft: liveDraft });
      }
    }
  }

  const count = messages?.length ?? 0;
  const activity = state?.activity ?? null;
  const flavour = useChatFlavour(busy, activity);
  useEffect(() => {
    if (following.current) end.current?.scrollIntoView({ block: "end" });
  }, [count, activity, busy, liveDraft]);

  /** Keeps the log at the bottom while a reply reveals, unless the user scrolled up. */
  const onGrow = useCallback(() => {
    if (following.current) end.current?.scrollIntoView({ block: "end" });
  }, []);

  /** Follows new messages only while the log is scrolled to the bottom. */
  function onScroll() {
    const el = log.current;
    if (el) {
      following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
    }
  }

  function scrollToEnd() {
    following.current = true;
    end.current?.scrollIntoView({ block: "end" });
  }

  async function post(text: string): Promise<void> {
    setSending(true);
    setSendError(null);
    try {
      if (subject.kind === "new-exploration") {
        const created = await createExploration({ repoIds: [...subject.repoIds], message: text });
        void queryClient.invalidateQueries({ queryKey: queryKeys.explorations });
        subject.onCreated(created);
        return;
      }
      const next = await sendChat(target!, text);
      queryClient.setQueryData<ChatState>(chatKeyOf(target!), next);
      if (subject.kind === "exploration") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.explorations });
      }
      scrollToEnd();
    } catch (cause) {
      const removed =
        subject.kind === "new-exploration" && cause instanceof ApiError && cause.status === 404;
      if (removed) void queryClient.invalidateQueries({ queryKey: queryKeys.repos });
      throw new Error(
        cause instanceof ApiError && cause.status === 409
          ? "The chat is still answering. Wait, or send /clear."
          : removed
            ? REPO_REMOVED_MESSAGE
            : errorMessage(cause),
        { cause },
      );
    } finally {
      setSending(false);
    }
  }

  async function sendDraft() {
    if (!canSendChat(draft, busy) || sending) return;
    if (isClearCommand(draft) && clearNeedsConfirm(busy)) {
      setConfirmClear({ fromDraft: true });
      return;
    }
    try {
      await post(draft.trim());
      clearDraft();
    } catch (error) {
      setSendError(errorMessage(error));
    }
  }

  async function clear() {
    if (clearNeedsConfirm(busy)) {
      setConfirmClear({ fromDraft: false });
      return;
    }
    try {
      await post(CHAT_CLEAR_COMMAND);
    } catch (error) {
      setSendError(errorMessage(error));
    }
  }

  const canClear = busy || count > 0;
  const needsId = messages ? needsCardId(messages, repoTasks, repoId) : null;
  /** Whether Send can go: a new exploration needs nothing loaded. */
  const ready = target === null || !chat.isPending;

  return {
    subject,
    target,
    repoId,
    taskId,
    scopeRepoIds,
    ready,
    chat,
    repoTasks,
    draft,
    setDraft,
    clearDraft,
    sending,
    sendError,
    setSendError,
    confirmClear,
    setConfirmClear,
    fade,
    log,
    end,
    onScroll,
    messages,
    busy,
    liveDraft,
    count,
    flavour,
    onGrow,
    post,
    sendDraft,
    clear,
    canClear,
    needsId,
  };
}
