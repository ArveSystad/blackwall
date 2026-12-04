/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Muted Markdown (.bw-md-muted) dims its children by redirecting the colour variables that the
// @theme inline utilities read at the point of use. Read from disk: vitest hands CSS imports to
// tests as empty strings.
const src = fileURLToPath(new URL(".", import.meta.url));
const styles = readFileSync(join(src, "styles.css"), "utf8");
const code = styles.replace(/\/\*[\s\S]*?\*\//g, (comment) => " ".repeat(comment.length));

/** The body of the first block opened by `selector`, up to its matching brace. */
function block(selector: string): string {
  const start = code.indexOf(selector);
  expect(start).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = start + selector.length - 1; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return code.slice(start + selector.length, i);
  }
  throw new Error(`unclosed ${selector}`);
}

/** Whether `body` declares `name: value` directly (not inside a nested block). */
function declares(body: string, name: string, value: string): boolean {
  return body
    .split(/[;{}]/)
    .map((declaration) => declaration.trim())
    .includes(`${name}: ${value}`);
}

describe("muted Markdown", () => {
  it("redirects every Markdown colour token to the host colour", () => {
    const body = block(".bw-md-muted {");
    for (const name of [
      "--fg",
      "--fg-muted",
      "--fg-strong",
      "--md-h1",
      "--md-h2",
      "--md-h3",
      "--md-code",
    ])
      expect(declares(body, name, "currentColor"), name).toBe(true);
    expect(declares(body, "--md-rule", "var(--border)")).toBe(true);
  });

  it("keeps the colour mappings in @theme inline", () => {
    const body = block("@theme inline {");
    expect(declares(body, "--color-foreground", "var(--fg)")).toBe(true);
    expect(declares(body, "--color-foreground-strong", "var(--fg-strong)")).toBe(true);
    expect(declares(body, "--color-muted-foreground", "var(--fg-muted)")).toBe(true);
    for (const name of ["h1", "h2", "h3", "code", "rule"])
      expect(declares(body, `--color-md-${name}`, `var(--md-${name})`), name).toBe(true);
  });

  for (const selector of [":root {", ':root[data-theme="light"] {'])
    it(`defines the Markdown accents in ${selector}`, () => {
      const body = block(selector);
      for (const name of ["--md-h1", "--md-h2", "--md-h3", "--md-code", "--md-rule"])
        expect(body, name).toContain(`${name}:`);
    });
});
