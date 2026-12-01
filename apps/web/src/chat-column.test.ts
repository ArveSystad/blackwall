/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The chat column rules must stay unlayered so margin-inline: auto beats the m-0 utilities. Read
// from disk: vitest hands CSS imports to tests as empty strings.
const src = fileURLToPath(new URL(".", import.meta.url));
const styles = readFileSync(join(src, "styles.css"), "utf8");
const code = styles.replace(/\/\*[\s\S]*?\*\//g, (comment) => " ".repeat(comment.length));

function depthAt(index: number): number {
  const before = code.slice(0, index);
  return (before.match(/\{/g)?.length ?? 0) - (before.match(/\}/g)?.length ?? 0);
}

describe("chat column", () => {
  for (const selector of [".bw-chat-column {", ".bw-chat-prose > :not(.bw-illustration) {"]) {
    it(`keeps ${selector} unlayered`, () => {
      const index = code.indexOf(selector);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(depthAt(index)).toBe(0);
      const body = code.slice(index + selector.length, code.indexOf("}", index));
      expect(body).toContain("margin-inline: auto");
      expect(body).toContain("max-width: var(--bw-chat-column, none)");
    });
  }
});
