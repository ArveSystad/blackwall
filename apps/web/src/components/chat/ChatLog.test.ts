import type { ChatMessage } from "@blackwall/shared";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatBusyLine, ChatLog } from "./ChatLog";
import type { ChatConversation } from "./use-chat-conversation";

const message = (id: string, role: ChatMessage["role"], text: string): ChatMessage => ({
  id,
  role,
  text,
  actions: [],
  createdAt: "2026-01-01T00:00:00.000Z",
});

function conversation(overrides: Record<string, unknown> = {}): ChatConversation {
  const messages = [message("u1", "user", "How does it flow?"), message("e1", "error", "Boom")];
  return {
    chat: { isPending: false, isError: false },
    log: createRef(),
    end: createRef(),
    onScroll: () => {},
    onGrow: () => {},
    messages,
    busy: false,
    flavour: "Reading the code",
    liveDraft: null,
    count: messages.length,
    fade: null,
    target: { repoId: "r1", taskId: null },
    repoId: "r1",
    taskId: null,
    scopeRepoIds: [],
    repoTasks: [],
    needsId: null,
    subject: { kind: "repo" },
    ...overrides,
  } as unknown as ChatConversation;
}

const renderLog = (c: ChatConversation) =>
  renderToStaticMarkup(createElement(ChatLog, { conversation: c, label: "Messages" }));

describe("ChatLog", () => {
  it("scrolls at full width", () => {
    const html = renderLog(conversation());
    const classes = /<div[^>]*role="log"[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(classes).toContain("overflow-auto");
    expect(classes).not.toContain("max-w-");
  });

  it("keeps the user bubble and the error line in the reading column", () => {
    const html = renderLog(conversation());
    expect(html).toMatch(/<div class="bw-chat-column[^"]*"><div[^>]*>.*How does it flow\?/);
    expect(html).toMatch(/<p class="bw-chat-column[^"]*">.*Boom/);
  });

  it("keeps the intro in the reading column", () => {
    const html = renderLog(conversation({ messages: [], count: 0 }));
    expect(html).toMatch(/<p class="bw-chat-column[^"]*">Channel open/);
  });
});

describe("ChatBusyLine", () => {
  it("keeps the flavour in the reading column", () => {
    const html = renderToStaticMarkup(
      createElement(ChatBusyLine, { conversation: conversation({ busy: true }) }),
    );
    expect(html).toMatch(/<div class="bw-chat-column[^"]*">.*Reading the code/);
  });
});
