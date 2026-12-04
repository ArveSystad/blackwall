import { findingSchema, type DeliveryPlan, type Finding, type Task } from "@blackwall/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { modKeyLabel } from "../../keyboard";
import { makeTask } from "../../test-fixtures";
import { Outbound, Reviewed } from "./FinishPanel";
import type { TaskAction } from "./use-task-action";

const plan: DeliveryPlan = {
  actions: [{ kind: "push-branch", branch: "feature/x", remote: "origin" }],
  squash: null,
  completed: [],
};

function render(
  task: Task,
  deliveryPlan: DeliveryPlan = plan,
  findings: readonly Finding[] = [],
): string {
  const action: TaskAction = { pending: false, error: null, run: vi.fn(), clearError: vi.fn() };
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(Outbound, {
        task,
        plan: deliveryPlan,
        findings,
        action,
        loadPicks: () => undefined,
        onPicksChange: () => {},
      }),
    ),
  );
}

/** The `<button …>…</button>` whose text contains `text`. */
function button(html: string, text: string): string {
  const match = [...html.matchAll(/<button[^>]*>.*?<\/button>/g)].find((m) => m[0].includes(text));
  if (!match) throw new Error(`no button with ${text}`);
  return match[0];
}

describe("Outbound", () => {
  it("locks the finish gate while the task is delivering", () => {
    const html = render(makeTask({ status: "needs-you", gate: "finish", delivering: true }));
    const confirm = button(html, "Finishing…");
    expect(confirm).toContain('disabled=""');
    expect(confirm).toContain("animate-spin");
    expect(confirm).not.toContain(modKeyLabel("↵"));
    expect(button(html, "One more fix round")).toContain('disabled=""');
    const checkboxes = html.match(/<input type="checkbox"[^>]*>/g) ?? [];
    expect(checkboxes.length).toBeGreaterThan(0);
    for (const checkbox of checkboxes) expect(checkbox).toContain('disabled=""');
  });

  it("offers the confirm otherwise", () => {
    const html = render(makeTask({ status: "needs-you", gate: "finish", delivering: false }));
    const confirm = button(html, "Confirm and send 1 action");
    expect(confirm).not.toContain('disabled=""');
    expect(confirm).not.toContain("animate-spin");
    expect(confirm).toContain(modKeyLabel("↵"));
  });

  it("offers a destination only for follow-ups whose repo takes GitHub issues", () => {
    const item = { description: "d", repoId: "r1", repoName: "app", created: null };
    const html = render(makeTask({ status: "needs-you", gate: "finish" }), {
      actions: [
        {
          kind: "create-tasks",
          items: [
            { ...item, title: "Local only", issueTarget: null },
            {
              ...item,
              title: "On GitHub",
              issueTarget: { owner: "acme", repo: "app", connectionId: "c1" },
            },
          ],
        },
      ],
      squash: null,
      completed: [],
    });
    expect(html).toContain('aria-label="Destination for On GitHub"');
    expect(html).not.toContain('aria-label="Destination for Local only"');
    expect(html).toContain("GitHub issue");
  });

  it("shows a follow-up's description", () => {
    const html = render(makeTask({ status: "needs-you", gate: "finish" }), {
      actions: [
        {
          kind: "create-tasks",
          items: [
            {
              title: "Tidy the parser",
              description: "Split the tokenizer out of parse.ts.",
              repoId: "r1",
              repoName: "app",
              issueTarget: null,
              created: null,
            },
          ],
        },
      ],
      squash: null,
      completed: [],
    });
    expect(html).toContain("Split the tokenizer out of parse.ts.");
  });

  it("shows each review finding's location and explanation preview", () => {
    const finding = findingSchema.parse({
      id: "f1",
      taskId: "t1",
      runId: null,
      stepId: null,
      reviewerAgentId: "a1",
      severity: "medium",
      tags: [],
      file: "src/a.ts",
      lineStart: 3,
      lineEnd: 4,
      title: "Null deref",
      explanation: "**Null** deref when x is empty.\n\nMore.",
      suggestedFix: "guard x before use",
      status: "open",
      mergedIntoId: null,
      round: 1,
      createdAt: "2026-10-08T10:00:00Z",
      updatedAt: "2026-10-08T10:00:00Z",
    });
    const html = render(
      makeTask({
        status: "needs-you",
        gate: "triage",
        mode: "review",
        origin: {
          kind: "github-pr",
          url: "https://github.com/acme/app/pull/1",
          owner: "acme",
          repo: "app",
          number: 1,
          connectionId: null,
        },
      }),
      {
        actions: [
          { kind: "pr-review", url: "https://github.com/acme/app/pull/1", findingIds: ["f1"] },
        ],
        squash: null,
        completed: [],
      },
      [finding],
    );
    expect(html).toContain("src/a.ts:3-4");
    expect(html).toContain("Null deref when x is empty.");
    const toggle = [
      ...html.matchAll(/<button[^>]*aria-label="Show details for Null deref"[^>]*>/g),
    ];
    expect(toggle).toHaveLength(1);
    expect(toggle[0]?.[0]).toContain('aria-expanded="false"');
    expect(html).not.toContain("guard x before use");
  });

  it("shows a follow-up created earlier with its link and no checkbox", () => {
    const url = "https://github.com/acme/app/issues/9";
    const html = render(makeTask({ status: "needs-you", gate: "finish" }), {
      actions: [
        {
          kind: "create-tasks",
          items: [
            {
              title: "Done already",
              description: "d",
              repoId: "r1",
              repoName: "app",
              issueTarget: { owner: "acme", repo: "app", connectionId: "c1" },
              created: { destination: "github-issue", url },
            },
          ],
        },
      ],
      squash: null,
      completed: [],
    });
    expect(html).toContain(`href="${url}"`);
    // Only the action's own checkbox, none on the created item.
    expect(html.match(/<input type="checkbox"/g)).toHaveLength(1);
    expect(html).not.toContain("Destination for");
  });

  describe("follow-ups the plan proposed", () => {
    const listed = "## Changes\n\n### Follow-up tasks\n\n- A";
    const notice = "The plan proposed follow-ups but none were returned.";
    const followUp = { title: "A", description: "d", repoId: null };
    const finishing = { status: "needs-you", gate: "finish" } as const;
    const offered: DeliveryPlan = {
      actions: [
        {
          kind: "create-tasks",
          items: [
            {
              title: "A",
              description: "d",
              repoId: "r1",
              repoName: "app",
              issueTarget: null,
              created: null,
            },
          ],
        },
      ],
      squash: null,
      completed: [],
    };

    it("notes a work task whose summary returned none", () => {
      expect(render(makeTask({ ...finishing, plan: listed, followUps: [] }))).toContain(notice);
    });

    it("notes nothing when the summary returned them", () => {
      // All created already: no create-tasks action, but the summary had them.
      expect(render(makeTask({ ...finishing, plan: listed, followUps: [followUp] }))).not.toContain(
        notice,
      );
      expect(
        render(makeTask({ ...finishing, plan: listed, followUps: [followUp] }), offered),
      ).not.toContain(notice);
    });

    it("notes nothing for a review task or a plan without the list", () => {
      expect(
        render(
          makeTask({
            ...finishing,
            gate: "triage",
            mode: "review",
            origin: {
              kind: "github-pr",
              url: "https://github.com/acme/app/pull/1",
              owner: "acme",
              repo: "app",
              number: 1,
              connectionId: null,
            },
            plan: listed,
          }),
        ),
      ).not.toContain(notice);
      expect(
        render(makeTask({ ...finishing, plan: "## Changes\n\n- A", followUps: [] })),
      ).not.toContain(notice);
    });
  });
});

describe("Reviewed", () => {
  function renderReviewed(task: Task): string {
    const action: TaskAction = { pending: false, error: null, run: vi.fn(), clearError: vi.fn() };
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Reviewed, { task, action }),
      ),
    );
  }

  it("offers Refresh and the pull request, but no Re-review before a refresh shows new commits", () => {
    const html = renderReviewed(
      makeTask({
        status: "done",
        mode: "review",
        deliveryTargets: ["pr-review"],
        origin: {
          kind: "github-pr",
          url: "https://github.com/acme/web/pull/914",
          owner: "acme",
          repo: "web",
          number: 914,
          connectionId: null,
        },
      }),
    );
    expect(button(html, "Refresh")).not.toContain('disabled=""');
    expect(html).toContain("Open pull request");
    expect(html).toContain('href="https://github.com/acme/web/pull/914"');
    expect(html).not.toContain("Re-review");
  });
});
