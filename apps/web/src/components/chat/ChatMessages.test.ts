import type { ChatMessage } from "@blackwall/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Markdown } from "../Markdown";
import { MessageItem } from "./ChatMessages";

vi.mock("../Markdown", () => ({
  Markdown: (props: ComponentProps<typeof Markdown>) =>
    createElement("div", {
      "data-controls": String(props.illustrationControls),
      "data-classes": props.className,
    }),
}));

const assistant: ChatMessage = {
  id: "m1",
  role: "assistant",
  text: "Here is the flow.",
  actions: [],
  createdAt: "2026-01-01T00:00:00.000Z",
};

function render(streamFrom: number | null) {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(MessageItem, {
        message: assistant,
        target: { repoId: "r1" },
        repoId: "r1",
        tasks: [],
        needsId: null,
        fadeIn: false,
        streamFrom,
        onGrow: () => {},
      }),
    ),
  );
}

const copies = (html: string) => [
  ...html.matchAll(/<div data-controls="(\w+)" data-classes="([^"]*)"/g),
];

describe("MessageItem assistant reply", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows no illustration controls in either copy while streaming", () => {
    vi.stubGlobal("window", {});
    const found = copies(render(0));
    expect(found).toHaveLength(2);
    for (const [, controls, classes] of found) {
      expect(controls).toBe("false");
      expect(classes).toContain("bw-chat-prose");
    }
  });

  it("gives the final reply's single copy its controls", () => {
    const html = render(null);
    const found = copies(html);
    expect(found).toHaveLength(1);
    expect(found[0]?.[1]).toBe("true");
    expect(found[0]?.[2]).toContain("bw-chat-prose");
    expect(html).toMatch(/<div class="bw-chat-column[^"]*">.*Turn into task/);
  });
});
