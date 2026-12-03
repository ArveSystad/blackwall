import { describe, expect, it } from "vitest";
import {
  buildSystemPrompt,
  CHAT_FOCUS_CHARS,
  CHAT_HISTORY_ENTRY_CHARS,
  chatStatePrompt,
  chatSystemPrompt,
  EXPLORE_ATTACHED_ISSUE_CHARS,
  EXPLORE_ISSUES_MAX_CHARS,
  EXPLORE_ISSUES_PER_REPO,
  exploreStatePrompt,
  exploreSystemPrompt,
  findingsContract,
  MEMORIES_PROMPT_CHARS,
  memoriesPromptSection,
  missingPlanSections,
  PLAN_SECTIONS,
  voiceCommandPrompt,
  voiceSystemPrompt,
} from "./prompts.js";
import { VOICE_TOOL_NAMES } from "../voice/tools.js";

const agent = { prompt: "You are the security reviewer." };

describe("buildSystemPrompt", () => {
  it("injects the tag list and findings contract for code reviewers", () => {
    const prompt = buildSystemPrompt({
      agent,
      stage: "code-review",
      profile: "read-only",
      cli: "claude",
      tags: ["security", "ux"],
    });
    expect(prompt.startsWith("You are the security reviewer.")).toBe(true);
    expect(prompt).toContain("## Findings output contract");
    expect(prompt).toContain("`security`, `ux`");
    expect(prompt).toContain('"severity": "critical" | "high" | "medium" | "low"');
    expect(prompt).toContain("You are read-only.");
  });

  it("leaves the contract out of other stages", () => {
    const prompt = buildSystemPrompt({
      agent: { prompt: "You are the implementer." },
      stage: "implement",
      profile: "implement",
      cli: "claude",
      tags: ["security"],
    });
    expect(prompt).not.toContain("Findings output contract");
    expect(prompt).not.toContain("Plan output contract");
    expect(prompt).toContain("Do not commit, push");
    expect(prompt).toContain("`.blackwall/artifacts/`");
  });

  it("tells only implementers about artifacts", () => {
    const prompt = buildSystemPrompt({
      agent,
      stage: "code-review",
      profile: "read-only",
      cli: "claude",
      tags: [],
    });
    expect(prompt).not.toContain(".blackwall/artifacts/");
  });

  it("injects the plan contract for the planner", () => {
    const prompt = buildSystemPrompt({
      agent: { prompt: "You are the planner." },
      stage: "inform",
      profile: "read-only",
      cli: "claude",
      tags: [],
    });
    expect(prompt).toContain("## Plan output contract");
    expect(prompt).toContain("## Summary");
    expect(prompt.indexOf("## Summary")).toBeLessThan(prompt.indexOf("## Goal"));
    expect(prompt).not.toContain("Questions output contract");
  });

  it("injects the plan and questions contracts for plan review", () => {
    const prompt = buildSystemPrompt({
      agent: { prompt: "You are the plan reviewer." },
      stage: "plan-review",
      profile: "read-only",
      cli: "claude",
      tags: [],
    });
    expect(prompt).toContain("## Plan output contract");
    expect(prompt).toContain("## Questions output contract");
    expect(prompt).toContain('"needsHuman"');
    expect(prompt).not.toContain("Findings output contract");
  });

  it("guides implementers on Claude Code, Copilot and OpenCode to the sub-agent", () => {
    const implementer = { agent, stage: "implement", profile: "implement", tags: [] } as const;
    const onClaude = buildSystemPrompt({ ...implementer, cli: "claude" });
    expect(onClaude).toContain("## Sub-agents");
    expect(onClaude).toContain("`blackwall-worker`");
    expect(onClaude).toContain("through the Agent tool");
    const onCopilot = buildSystemPrompt({ ...implementer, cli: "copilot" });
    expect(onCopilot).toContain("## Sub-agents");
    expect(onCopilot).toContain("`blackwall-worker`, is available through the task tool");
    expect(onCopilot).toContain("never in the background");
    const onOpencode = buildSystemPrompt({ ...implementer, cli: "opencode" });
    expect(onOpencode).toContain("## Sub-agents");
    expect(onOpencode).toContain("`blackwall-worker`, is available through the task tool");
    expect(onOpencode).toContain("an edit across named files");
    expect(onOpencode).not.toContain("Delegate fact-finding only");
  });

  it("guides read-only stages on Claude Code, Copilot and OpenCode to fact-finding only", () => {
    for (const [stage, cli, tool] of [
      ["inform", "claude", "Agent"],
      ["plan-review", "copilot", "task"],
      ["code-review", "opencode", "task"],
    ] as const) {
      const prompt = buildSystemPrompt({ agent, stage, profile: "read-only", cli, tags: [] });
      expect(prompt).toContain("## Sub-agents");
      expect(prompt).toContain(`\`blackwall-worker\`, is available through the ${tool} tool`);
      expect(prompt).toContain("Delegate fact-finding only");
      expect(prompt).toContain("send one worker per area, in parallel");
      expect(prompt).toContain("Keep every judgement for yourself");
      expect(prompt).toContain("absolute paths for reference repos");
      expect(prompt).not.toContain("an edit across named files");
    }
  });

  it("lists reference repos for read-only agents only", () => {
    const referenceRepos = [{ name: "lib", path: "/code/lib" }];
    const reviewer = buildSystemPrompt({
      agent,
      stage: "code-review",
      profile: "read-only",
      cli: "claude",
      tags: [],
      referenceRepos,
    });
    expect(reviewer).toContain("## Reference repos");
    expect(reviewer).toContain("- lib: /code/lib");
    expect(reviewer).toContain("git commands do not work on them");
    expect(reviewer).toContain("`<name>/<path>`");
    expect(
      buildSystemPrompt({
        agent,
        stage: "code-review",
        profile: "read-only",
        cli: "claude",
        tags: [],
      }),
    ).not.toContain("## Reference repos");
    expect(
      buildSystemPrompt({
        agent,
        stage: "implement",
        profile: "implement",
        cli: "claude",
        tags: [],
        referenceRepos,
      }),
    ).not.toContain("## Reference repos");
  });

  it("says when no tags are defined", () => {
    expect(findingsContract([])).toContain("(none defined)");
  });

  it("allows a Mermaid diagram in explanations and asks for changed-line locations", () => {
    const contract = findingsContract([]);
    expect(contract).toContain("The `explanation` is markdown.");
    expect(contract).toContain("```mermaid");
    expect(contract).toContain("Never use SVG");
    expect(contract).toContain("`lineStart` and `lineEnd` must be null");
  });
});

describe("missingPlanSections", () => {
  it("lists the contract headings a plan lacks", () => {
    const plan = "## Goal\n\nx\n\n## approach\n\ny\n\n## Changes ##\n\n- `a.ts`\n";
    expect(missingPlanSections(plan)).toEqual(["Summary", "Risks", "Verification"]);
  });

  it("accepts a plan with every section", () => {
    const plan = PLAN_SECTIONS.map((s) => `## ${s}\n\ntext`).join("\n\n");
    expect(missingPlanSections(plan)).toEqual([]);
  });
});

describe("chat prompts", () => {
  it("gives the chat the read-only rules and every action kind", () => {
    const prompt = chatSystemPrompt([], { repoActions: true });
    expect(prompt).toContain("You are read-only.");
    for (const kind of [
      "create-task",
      "message-task",
      "answer-question",
      "stop-task",
      "resume-task",
      "update-repo-env",
    ]) {
      expect(prompt).toContain(`\`${kind}\``);
    }
  });

  it("offers actions on repos only with repoActions, and takes repo ids from the state block", () => {
    const task = chatSystemPrompt();
    expect(task).not.toContain("update-repo-env");
    expect(task).not.toContain("Repositories");
    expect(task).not.toContain("repo ids");

    const repo = chatSystemPrompt([], { repoActions: true });
    expect(repo).toContain("its `Repositories` section is the only source of repo ids");
    expect(repo).toContain("Use only task, question and repo ids from the state block");
    expect(repo).toContain("never values");
  });

  it("lists registered repos with env names, marking this repo", () => {
    const base = { tasks: [], backlog: [], text: "Hi" };
    expect(chatStatePrompt(base)).not.toContain("### Repositories");
    const prompt = chatStatePrompt({
      ...base,
      currentRepoId: "r1",
      repos: [
        {
          id: "r1",
          name: "blackwall",
          host: "github.com",
          defaultCli: "claude",
          envNames: { claude: ["BAR", "FOO"], copilot: [] },
        },
        { id: "r2", name: "local", host: null, defaultCli: "copilot", envNames: {} },
      ],
    });
    expect(prompt).toContain(
      "### Repositories\n\n- `r1` blackwall (this repo) · host github.com · default cli claude · env claude: BAR, FOO; copilot: (none); opencode: (none)\n- `r2` local · host none · default cli copilot · env claude: (none); copilot: (none); opencode: (none)",
    );
    expect(prompt.indexOf("### Backlog")).toBeLessThan(prompt.indexOf("### Repositories"));
  });

  it("lets the chat draw svg illustrations in the app's palette", () => {
    const prompt = chatSystemPrompt();
    expect(prompt).toContain("```svg");
    expect(prompt).toContain("viewBox");
    expect(prompt).toContain("cyan");
    expect(prompt).toContain("```mermaid");
    expect(prompt).toContain("accTitle");
    expect(prompt).toContain("flowcharts");
  });

  it("lists the chat's reference repos only when it has some", () => {
    expect(chatSystemPrompt()).not.toContain("## Reference repos");
    const prompt = chatSystemPrompt([
      { name: "lib", path: "/code/lib" },
      { name: "api", path: "/code/api" },
    ]);
    expect(prompt).toContain("## Reference repos");
    expect(prompt).toContain("- lib: /code/lib\n- api: /code/api");
    expect(prompt.indexOf("## Reference repos")).toBeLessThan(
      prompt.indexOf("## Actions contract"),
    );
  });

  it("lists the tasks and backlog before the user's text", () => {
    const prompt = chatStatePrompt({
      tasks: [
        {
          id: "t1",
          title: "Add dark mode",
          origin: { kind: "free-text" },
          mode: null,
          status: "needs-you",
          stage: "inform",
          gate: "plan-approval",
          error: null,
          shortSummary: null,
        },
      ],
      backlog: [],
      text: "What is waiting?",
    });
    expect(prompt).not.toContain("## Focused task");
    expect(prompt).toContain(
      "- `t1` Add dark mode · origin free-text · status needs-you · stage inform · gate plan-approval",
    );
    expect(prompt).toContain("### Backlog\n\n(none)");
    expect(prompt.endsWith("What is waiting?")).toBe(true);
  });

  it("replays earlier messages before the user's text, truncating long ones", () => {
    const without = chatStatePrompt({ tasks: [], backlog: [], text: "Next?" });
    expect(chatStatePrompt({ tasks: [], backlog: [], text: "Next?", history: [] })).toBe(without);
    expect(without).not.toContain("## Earlier conversation");

    const prompt = chatStatePrompt({
      tasks: [],
      backlog: [],
      text: "Next?",
      history: [
        { role: "user", text: "What is waiting?" },
        { role: "assistant", text: "x".repeat(CHAT_HISTORY_ENTRY_CHARS + 50) },
      ],
    });
    const earlier = prompt.indexOf("## Earlier conversation");
    expect(earlier).toBeGreaterThan(prompt.indexOf("### Backlog"));
    expect(earlier).toBeLessThan(prompt.indexOf("## Message"));
    expect(prompt).toContain("**User:** What is waiting?\n\n**Assistant:** ");
    expect(prompt).toContain(`**Assistant:** ${"x".repeat(CHAT_HISTORY_ENTRY_CHARS - 1)}…\n`);
    expect(prompt).not.toContain("x".repeat(CHAT_HISTORY_ENTRY_CHARS));
    expect(prompt.endsWith("## Message\n\nNext?")).toBe(true);
  });

  const failedTask = {
    id: "t2",
    title: "Fix login",
    origin: { kind: "free-text" as const },
    mode: null,
    status: "failed" as const,
    stage: "implement" as const,
    gate: null,
    error: "pnpm install failed:\n  ENOTFOUND registry",
    shortSummary: null,
  };
  const grillTask = {
    ...failedTask,
    id: "t3",
    title: "Add export",
    status: "needs-you" as const,
    stage: "plan-review" as const,
    gate: "questions" as const,
    error: null,
  };

  it("lists the error of failed tasks and the open questions per task", () => {
    const prompt = chatStatePrompt({
      tasks: [failedTask, grillTask, { ...failedTask, id: "t4", status: "done" as const }],
      backlog: [],
      questions: { t3: [{ id: "q1", question: "Zip or tar?" }] },
      text: "Status?",
    });
    expect(prompt).toContain(
      "- `t2` Fix login · origin free-text · status failed · stage implement · gate none · error: pnpm install failed: ENOTFOUND registry",
    );
    expect(prompt).toContain("gate questions\n  - question `q1`: Zip or tar?");
    // Only failed and interrupted tasks show their error.
    expect(prompt.match(/error:/g)).toHaveLength(1);
    expect(prompt).not.toContain("## Focused task");
  });

  it("gives the focused task in full before the message, capping its plan", () => {
    const plan = "p".repeat(CHAT_FOCUS_CHARS + 10);
    const question = { id: "q1", question: "Zip or tar?" };
    const prompt = chatStatePrompt({
      tasks: [failedTask, grillTask],
      backlog: [],
      questions: { t3: [question] },
      focus: { task: { ...grillTask, plan }, questions: [question] },
      text: "Which should I pick?",
    });
    const focus = prompt.indexOf("## Focused task");
    expect(focus).toBeGreaterThan(prompt.indexOf("### Backlog"));
    expect(focus).toBeLessThan(prompt.indexOf("## Message"));
    const section = prompt.slice(focus);
    expect(section).toContain('This conversation is about this task; "this task" means it.');
    expect(section).toContain(
      "- id `t3`\n- title Add export\n- status needs-you · stage plan-review · gate questions",
    );
    expect(section).toContain(`### Plan\n\n${"p".repeat(CHAT_FOCUS_CHARS - 1)}…`);
    expect(section).not.toContain("p".repeat(CHAT_FOCUS_CHARS));
    expect(section).toContain("### Open questions for the user\n\n- `q1` Zip or tar?");
    expect(section).not.toContain("### Error");

    const failed = chatStatePrompt({
      tasks: [failedTask],
      backlog: [],
      focus: { task: { ...failedTask, plan: null }, questions: [] },
      text: "Why?",
    });
    expect(failed).toContain("### Error\n\npnpm install failed:\n  ENOTFOUND registry");
    expect(failed).not.toContain("### Plan");
    expect(failed).not.toContain("- worktree");
  });

  it("names the focused task's worktree, branch and fork point", () => {
    const prompt = chatStatePrompt({
      tasks: [failedTask],
      backlog: [],
      focus: {
        task: { ...failedTask, plan: null },
        questions: [],
        worktree: { path: "/wt/t2", branch: "agent/t2", base: "develop" },
      },
      text: "Why?",
    });
    expect(prompt).toContain(
      "- status failed · stage implement · gate none\n- worktree `/wt/t2` (the current directory) · branch `agent/t2` · forked from `develop`",
    );
    expect(chatSystemPrompt()).toContain(
      "When the focused task lists a worktree, the current directory is that worktree",
    );
  });
});

describe("memoriesPromptSection", () => {
  const memory = (text: string, extra: object = {}) => ({
    kind: "convention" as const,
    text,
    files: null,
    pinned: false,
    ...extra,
  });

  it("is empty without notes", () => {
    expect(memoriesPromptSection([])).toBe("");
  });

  it("shows the heading, the stale warning, kind, files and pinned", () => {
    const section = memoriesPromptSection([
      memory("Use pnpm", { pinned: true }),
      memory("Run codegen first", { kind: "pitfall", files: ["gen.ts", "schema.ts"] }),
    ]);
    expect(section).toContain("## What blackwall remembers about this repo");
    expect(section).toContain("when a note disagrees with the code, the code wins");
    expect(section).toContain("- [convention] Use pnpm (pinned)\n");
    expect(section).toContain("- [pitfall] Run codegen first (files: gen.ts, schema.ts)");
  });

  it("caps the section without cutting a note", () => {
    const notes = Array.from({ length: 20 }, (_, i) => memory(`${i} ${"x".repeat(400)}`));
    const section = memoriesPromptSection(notes);
    expect(section.length).toBeLessThanOrEqual(MEMORIES_PROMPT_CHARS);
    const bullets = section.split("\n").filter((l) => l.startsWith("- "));
    expect(bullets.length).toBeGreaterThan(5);
    expect(bullets.length).toBeLessThan(20);
    for (const b of bullets) expect(b).toMatch(/x{400}$/);
  });

  it("goes into the chat state only when there are notes", () => {
    const base = { tasks: [], backlog: [], text: "Next?" };
    const prompt = chatStatePrompt({ ...base, memories: [memory("Use pnpm")] });
    expect(prompt).toContain("## What blackwall remembers about this repo");
    expect(prompt.indexOf("### Backlog")).toBeLessThan(prompt.indexOf("Use pnpm"));
    expect(prompt.indexOf("Use pnpm")).toBeLessThan(prompt.indexOf("## Message"));
    expect(chatStatePrompt({ ...base, memories: [] })).toBe(chatStatePrompt(base));
    expect(chatStatePrompt(base)).not.toContain("What blackwall remembers");
  });
});

describe("voice prompts", () => {
  const noContext = { repos: [], selectedRepoId: "r1", focus: null, waiting: [] };

  it("names every blackwall tool and keeps the agent to them", () => {
    const prompt = voiceSystemPrompt();
    for (const name of VOICE_TOOL_NAMES) expect(prompt).toContain(`\`${name}\``);
    expect(prompt).toContain("Act only through the blackwall tools");
    expect(prompt).toContain("speech transcript");
    expect(prompt).toContain("call no tool and ask");
    expect(prompt).toContain("On a task page, chat always goes to the focused task's conversation");
    expect(prompt).toContain("use only ids from the `Voice state` block");
  });

  it("lists waiting items, the runner and the draft, then the transcript", () => {
    const prompt = voiceCommandPrompt({
      text: "start the dark mode task",
      backlog: [{ id: "b1", title: "Dark mode toggle" }],
      runner: { enabled: true, global: true },
      draft: null,
      ...noContext,
    });
    expect(prompt).toContain("- `b1` Dark mode toggle");
    expect(prompt).toContain("Backlog runner: on\n");
    expect(prompt).toContain("### Task draft\n\n(none)");
    expect(prompt.endsWith("## Transcript\n\nstart the dark mode task")).toBe(true);
  });

  it("puts the repo's notes before the transcript only when there are some", () => {
    const base = {
      text: "fix the login",
      backlog: [],
      runner: { enabled: true, global: true },
      draft: null,
      ...noContext,
    };
    const note = { kind: "convention" as const, text: "Use pnpm", files: null, pinned: false };
    const prompt = voiceCommandPrompt({ ...base, memories: [note] });
    expect(prompt).toContain("## What blackwall remembers about this repo");
    expect(prompt.indexOf("### Tasks waiting on you")).toBeLessThan(prompt.indexOf("Use pnpm"));
    expect(prompt.indexOf("Use pnpm")).toBeLessThan(prompt.indexOf("## Transcript"));
    expect(voiceCommandPrompt({ ...base, memories: [] })).toBe(voiceCommandPrompt(base));
    expect(voiceCommandPrompt(base)).not.toContain("What blackwall remembers");
  });

  it("says when Settings turned the runner off for every repo, and shows the draft", () => {
    const prompt = voiceCommandPrompt({
      text: "confirm",
      backlog: [],
      runner: { enabled: false, global: false },
      draft: { title: "Dark mode", description: "" },
      ...noContext,
    });
    expect(prompt).toContain("### Waiting backlog items\n\n(none)");
    expect(prompt).toContain("Backlog runner: off (off for every repo in Settings)");
    expect(prompt).toContain("- title: Dark mode\n- description: (empty)");
    expect(prompt).toContain("### Repositories\n\n(none)");
    expect(prompt).toContain("### Focused task\n\n(none)");
    expect(prompt).toContain("### Tasks waiting on you\n\n(none)");
  });

  it("lists the repos, the focused task with its open questions and the waiting tasks", () => {
    const prompt = voiceCommandPrompt({
      text: "answer question 3: yes",
      backlog: [],
      runner: { enabled: true, global: true },
      draft: null,
      repos: [
        { id: "r1", name: "app" },
        { id: "r2", name: "drops" },
      ],
      selectedRepoId: "r1",
      focus: {
        id: "t1",
        title: "Dark mode",
        repoName: "drops",
        status: "needs-you",
        gate: "questions",
        stage: "plan-review",
        // Q1 was answered: the open ones keep their numbers.
        questions: [
          { number: 2, question: "Which theme?" },
          { number: 3, question: "Keep the toggle?" },
        ],
      },
      waiting: [{ id: "t1", title: "Dark mode", repoName: "drops", gate: "questions" }],
    });
    expect(prompt).toContain("### Repositories\n\n- `r1` app (selected)\n- `r2` drops\n");
    expect(prompt).toContain(
      "- id: `t1`\n- title: Dark mode\n- repo: drops\n- status: needs-you\n- gate: questions\n- stage: plan-review",
    );
    expect(prompt).toContain(
      "Questions open for you:\n- Q2: Which theme?\n- Q3: Keep the toggle?\n",
    );
    expect(prompt).toContain("### Tasks waiting on you\n\n- `t1` Dark mode (drops, questions)\n");
    expect(prompt.indexOf("### Tasks waiting on you")).toBeLessThan(
      prompt.indexOf("## Transcript"),
    );
  });

  it("lists no questions away from the questions gate", () => {
    const prompt = voiceCommandPrompt({
      text: "approve the plan",
      backlog: [],
      runner: { enabled: true, global: true },
      draft: null,
      ...noContext,
      focus: {
        id: "t1",
        title: "Dark mode",
        repoName: "app",
        status: "needs-you",
        gate: "plan-approval",
        stage: "plan-review",
        questions: [],
      },
    });
    expect(prompt).toContain("- gate: plan-approval");
    expect(prompt).not.toContain("Questions open for you");
  });
});

describe("voice prompts in Discover", () => {
  const base = {
    text: "ask how auth works",
    backlog: [],
    runner: { enabled: true, global: true },
    draft: null,
    repos: [],
    selectedRepoId: "r1",
    focus: null,
    waiting: [],
  };

  it("names the open exploration", () => {
    const prompt = voiceCommandPrompt({ ...base, discover: true, exploration: { title: "Auth" } });
    expect(prompt).toContain("The user is in Discover");
    expect(prompt).toContain("- open exploration: Auth");
  });

  it("says when no exploration is open, and adds nothing outside Discover", () => {
    expect(voiceCommandPrompt({ ...base, discover: true, exploration: null })).toContain(
      "the user is starting a new one",
    );
    expect(voiceCommandPrompt(base)).not.toContain("### Discover");
  });
});

describe("exploration prompts", () => {
  const task = {
    id: "t1",
    title: "Fix login",
    origin: { kind: "free-text" as const },
    mode: null,
    status: "running" as const,
    stage: "implement" as const,
    gate: null,
    error: null,
    shortSummary: null,
  };

  it("lists the scope with home first, then each repo's tasks and backlog", () => {
    const prompt = exploreStatePrompt({
      repos: [
        { id: "r1", name: "web", host: "github.com", tasks: [task], backlog: [] },
        {
          id: "r2",
          name: "api",
          host: null,
          tasks: [],
          backlog: [{ id: "b1", title: "Rate limit", status: "waiting", freeText: "" }],
        },
      ],
      text: "How does login reach the api?",
    });
    expect(prompt).toContain(
      "### Scope\n\n- `r1` web · host github.com (home)\n- `r2` api · host none\n",
    );
    expect(prompt.indexOf("#### web")).toBeLessThan(prompt.indexOf("- `t1` Fix login"));
    expect(prompt.indexOf("#### api")).toBeLessThan(prompt.indexOf("- `b1` Rate limit"));
    expect(prompt.indexOf("- `t1` Fix login")).toBeLessThan(prompt.indexOf("#### api"));
    expect(prompt.endsWith("## Message\n\nHow does login reach the api?")).toBe(true);
    expect(prompt).not.toContain("## Earlier conversation");
  });

  it("replays history on a fresh session", () => {
    const prompt = exploreStatePrompt({
      repos: [{ id: "r1", name: "web", host: null, tasks: [], backlog: [] }],
      text: "And then?",
      history: [{ role: "user", text: "Hi" }],
    });
    expect(prompt).toContain("## Earlier conversation\n\n**User:** Hi");
  });

  const repo = (id: string, name: string, issues?: { key: string; title: string }[]) => ({
    id,
    name,
    host: null,
    tasks: [],
    backlog: [],
    ...(issues ? { issues: issues.map((i) => ({ labels: [], excerpt: "", ...i })) } : {}),
  });
  const many = (n: number, prefix = "#") =>
    Array.from({ length: n }, (_, i) => ({ key: `${prefix}${i + 1}`, title: `Issue ${i + 1}` }));

  it("lists each repo's issues with key, title, labels and excerpt", () => {
    const prompt = exploreStatePrompt({
      repos: [
        {
          ...repo("r1", "web"),
          issues: [
            { key: "#12", title: "Login fails", labels: ["bug", "ui"], excerpt: "Steps:\n  open" },
          ],
        },
        repo("r2", "api", []),
        repo("r3", "jobs", [{ key: "ABC-7", title: "Retry queue" }]),
      ],
      text: "Which issues touch login?",
    });
    expect(prompt).toContain(
      "### Issues\n\nweb:\n\n- `#12` Login fails · labels bug, ui · Steps: open\n\njobs:\n\n- `ABC-7` Retry queue\n",
    );
    expect(prompt).not.toContain("api:");
    expect(prompt.indexOf("#### jobs")).toBeLessThan(prompt.indexOf("### Issues"));
    expect(prompt.indexOf("### Issues")).toBeLessThan(prompt.indexOf("## Message"));
  });

  it("leaves the Issues section out when no repo has issues", () => {
    const prompt = exploreStatePrompt({
      repos: [repo("r1", "web", []), repo("r2", "api")],
      text: "Hi",
    });
    expect(prompt).not.toContain("### Issues");
    expect(prompt).not.toContain("### Attached issue");
  });

  it("caps issues per repo and notes how many were left out", () => {
    const prompt = exploreStatePrompt({
      repos: [repo("r1", "web", many(EXPLORE_ISSUES_PER_REPO + 5))],
      text: "Hi",
    });
    expect(prompt).toContain(`- \`#${EXPLORE_ISSUES_PER_REPO}\``);
    expect(prompt).not.toContain(`- \`#${EXPLORE_ISSUES_PER_REPO + 1}\``);
    expect(prompt).toContain("(5 more not listed)");
  });

  it("splits the character budget so one repo cannot crowd out the others", () => {
    const long = (n: number, prefix: string) =>
      many(n, prefix).map((i) => ({ ...i, excerpt: "x".repeat(400) }));
    const prompt = exploreStatePrompt({
      repos: [repo("r1", "web", long(25, "#")), repo("r2", "api", long(25, "API-"))],
      text: "Hi",
    });
    const section = prompt.slice(prompt.indexOf("### Issues"), prompt.indexOf("## Message"));
    expect(section.length).toBeLessThan(EXPLORE_ISSUES_MAX_CHARS + 200);
    expect(section).toContain("- `#1`");
    expect(section).toContain("- `API-1`");
    expect(section.match(/more not listed/g)).toHaveLength(2);
  });

  it("carries the attached issue capped, or a line when it could not be read", () => {
    const full = exploreStatePrompt({
      repos: [repo("r1", "web")],
      text: "Hi",
      attachedIssue: {
        key: "#12",
        title: "Login fails",
        context: `# Issue #12\n\n${"y".repeat(EXPLORE_ATTACHED_ISSUE_CHARS)}`,
        repo: { id: "r1", name: "web" },
      },
    });
    const section = full.slice(full.indexOf("### Attached issue"), full.indexOf("## Message"));
    expect(section).toContain("### Attached issue\n\nBelongs to `web` (`r1`)\n\n# Issue #12");
    expect(section.length).toBeLessThan(EXPLORE_ATTACHED_ISSUE_CHARS + 80);
    expect(section).toContain("…");

    const failed = exploreStatePrompt({
      repos: [repo("r1", "web")],
      text: "Hi",
      attachedIssue: { key: "ABC-7", title: "Retry queue", context: null },
    });
    expect(failed).toContain(
      "### Attached issue\n\nBelongs to no repo in scope\n\nABC-7 · Retry queue (details could not be read)\n",
    );
  });

  it("tells the assistant about issues and the attached issue", () => {
    expect(exploreSystemPrompt()).toContain("`Attached issue`");
  });

  it("offers only create-task, with a scope repo and references", () => {
    const prompt = exploreSystemPrompt([{ name: "api", path: "/code/api" }]);
    expect(prompt).toContain(
      "`create-task` `{ title, description, repoId?, referenceRepoIds?, fromAttachedIssue? }`",
    );
    expect(prompt).toContain(
      "Set `fromAttachedIssue` to true only when the task is the attached issue's own work",
    );
    expect(prompt).toContain("Propose no other action kind");
    expect(prompt).not.toContain("`message-task`");
    expect(prompt).not.toContain("`update-repo-env`");
    expect(prompt).toContain("## Illustrations");
    expect(prompt).toContain("```mermaid");
    expect(prompt).toContain("/code/api");
  });
});
