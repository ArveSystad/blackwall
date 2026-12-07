import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { chatActionSchema } from "@blackwall/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DB_FILENAME,
  MIGRATIONS_DIR,
  openDatabase,
  resolveDataDir,
  type OpenedDatabase,
} from "./database.js";
import { createRepositories } from "./repositories.js";

describe("resolveDataDir", () => {
  it("defaults to ~/.blackwall", () => {
    expect(resolveDataDir({})).toBe(join(homedir(), ".blackwall"));
  });

  it("honours BLACKWALL_HOME", () => {
    expect(resolveDataDir({ BLACKWALL_HOME: "/data/bw" })).toBe("/data/bw");
  });
});

describe("openDatabase", () => {
  let dir: string;
  let opened: OpenedDatabase | undefined;

  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), "blackwall-db-")), "nested");
  });

  afterEach(() => {
    opened?.close();
    opened = undefined;
    rmSync(join(dir, ".."), { recursive: true, force: true });
  });

  it("creates the data dir and database, in WAL mode with foreign keys on", () => {
    opened = openDatabase(dir);
    expect(opened.path).toBe(join(dir, DB_FILENAME));
    expect(existsSync(opened.path)).toBe(true);
    expect(opened.db.$client.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(opened.db.$client.pragma("foreign_keys", { simple: true })).toBe(1);

    const tables = opened.db.$client
      .prepare("select name from sqlite_master where type = 'table' order by name")
      .pluck()
      .all();
    expect(tables).toEqual(
      expect.arrayContaining([
        "agents",
        "connections",
        "findings",
        "grill_questions",
        "repos",
        "runs",
        "settings",
        "step_events",
        "steps",
        "tags",
        "tasks",
      ]),
    );
  });

  it("is idempotent across restarts and keeps data", () => {
    opened = openDatabase(dir);
    createRepositories(opened.db).settings.set("concurrency", 3);
    const migrations = () =>
      opened!.db.$client.prepare("select count(*) from __drizzle_migrations").pluck().get();
    const applied = migrations();
    opened.close();

    opened = openDatabase(dir);
    expect(migrations()).toBe(applied);
    expect(createRepositories(opened.db).settings.get("concurrency")).toBe(3);
  });

  it("upgrades a 0000_init database without losing child rows", () => {
    // Build a database at the first migration only, with a task that has a run.
    const oldMigrations = join(dir, "..", "migrations-0000");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 1);
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/app', 'app', 0, 0);
      insert into tasks (id, title, origin_kind, origin, repo_id, created_at, updated_at)
        values ('t1', 'Fix login', 'jira-issue', '{"key":"ABC-1","connectionId":null}', 'r1', 0, 0);
      insert into runs (id, task_id, number, created_at) values ('u1', 't1', 1, 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.tasks.get("t1")).toMatchObject({
      origin: { kind: "jira-issue", key: "ABC-1", connectionId: null },
      status: "queued",
      stage: null,
      followUps: [],
      baseBranch: null,
      parentTaskId: null,
      subtasks: [],
    });
    expect(r.runs.listByTask("t1")).toHaveLength(1);
  });

  it("backfills the remote key of repos from before 0029_repo_remote_key", () => {
    const oldMigrations = join(dir, "..", "migrations-0028");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0028_memory_vault") + 1,
    );
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, remote_url, created_at, updated_at) values
        ('r1', '/code/app', 'app', 'https://github.com/Acme/App.git', 0, 0),
        ('r2', '/code/lib', 'lib', 'git@github.com:acme/lib.git', 0, 0),
        ('r3', '/code/local', 'local', null, 0, 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.repos.get("r1")?.remoteKey).toBe("github.com/acme/app");
    expect(r.repos.get("r2")?.remoteKey).toBe("github.com/acme/lib");
    expect(r.repos.get("r3")?.remoteKey).toBeNull();
  });

  it("switches repos with a GHE (*.ghe.com) origin to Copilot when adding the default CLI", () => {
    // Build a database at the migration before the repo default CLI.
    const oldMigrations = join(dir, "..", "migrations-0005");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0006_repo_default_cli"),
    );
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    const insert = sqlite.prepare(
      "insert into repos (id, path, name, remote_url, created_at, updated_at) values (?, ?, ?, ?, 0, 0)",
    );
    insert.run("https", "/code/a", "a", "https://acme.ghe.com/o/r.git");
    insert.run("ssh", "/code/b", "b", "git@ACME.ghe.com:o/r.git");
    insert.run("tenant", "/code/e", "e", "ssh://git@other.ghe.com:2222/o/r.git");
    insert.run("github", "/code/c", "c", "https://github.com/o/r.git");
    insert.run("none", "/code/d", "d", null);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    const cli = (id: string) => r.repos.get(id)?.defaultCli;
    expect(cli("https")).toBe("copilot");
    expect(cli("ssh")).toBe("copilot");
    expect(cli("tenant")).toBe("copilot");
    expect(cli("github")).toBe("claude");
    expect(cli("none")).toBe("claude");
  });

  it("moves each agent's CLI onto its tasks, backlog items and steps when agents lose it", () => {
    // Build a database at the migration before CLI-agnostic agents.
    const oldMigrations = join(dir, "..", "migrations-0010");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0011_cli_agnostic_agents"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0010_task_follow_ups");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, default_cli, created_at, updated_at)
        values ('cp', '/code/cp', 'cp', 'copilot', 0, 0), ('cc', '/code/cc', 'cc', 'claude', 0, 0);
      insert into agents (id, name, cli, model, permission_overrides, created_at, updated_at)
        values ('claude', 'Planner', 'claude', 'opus', '{"allow":["Read"]}', 0, 0),
               ('copilot', 'Reviewer', 'copilot', null, '{}', 0, 0);
      insert into tasks (id, title, origin, repo_id, agents, follow_ups, created_at, updated_at)
        values ('t1', 'Fix login', '{"kind":"free-text"}', 'cp',
                '{"planner":"claude","planReviewers":["claude"],"codeReviewers":["copilot"]}',
                '[{"title":"Tidy up","description":"Later.","repoId":null}]', 0, 0),
               ('t2', 'Fix logout', '{"kind":"free-text"}', 'cc', '{"planner":"claude"}', '[]', 0, 0);
      insert into backlog_items (id, repo_id, title, origin, agents, source_task_id, created_at, updated_at)
        values ('b1', 'cc', 'Later', '{"kind":"free-text"}',
                '{"planner":"claude","codeReviewers":["copilot"]}', 't1', 0, 0);
      insert into runs (id, task_id, number, created_at) values ('u1', 't1', 1, 0);
      insert into steps (id, run_id, stage, agent_id, created_at)
        values ('s1', 'u1', 'inform', 'claude', 0), ('s2', 'u1', 'code-review', 'copilot', 0),
               ('s3', 'u1', 'checks', null, 0);
      insert into findings (id, task_id, step_id, reviewer_agent_id, severity, title, explanation, created_at, updated_at)
        values ('f1', 't1', 's2', 'copilot', 'low', 'Typo', 'A typo.', 0, 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.agents.get("claude")).toMatchObject({
      models: { claude: "opus" },
      permissionOverrides: { claude: { allow: ["Read"] } },
    });
    expect(r.agents.get("copilot")).toMatchObject({ models: {}, permissionOverrides: {} });
    // Agents and steps from before per-agent effort run and show at the CLI default.
    expect(r.agents.get("claude")?.efforts).toEqual({});
    expect(r.steps.get("s1")?.effort).toBeNull();
    expect(r.agents.get("claude")).not.toHaveProperty("cli");
    expect(r.tasks.get("t1")).toMatchObject({ cli: "copilot", agentClis: { claude: "claude" } });
    expect(r.tasks.get("t2")).toMatchObject({ cli: "claude", agentClis: {} });
    expect(r.backlogItems.get("b1")).toMatchObject({
      agentClis: { copilot: "copilot" },
      sourceTaskId: "t1",
    });
    expect(r.tasks.get("t1")?.followUps).toEqual([
      { title: "Tidy up", description: "Later.", repoId: null },
    ]);
    expect(r.steps.get("s1")).toMatchObject({ agentId: "claude", cli: "claude" });
    expect(r.steps.get("s2")).toMatchObject({ agentId: "copilot", cli: "copilot" });
    expect(r.steps.get("s3")).toMatchObject({ agentId: null, cli: null });
    expect(r.findings.get("f1")).toMatchObject({ stepId: "s2", reviewerAgentId: "copilot" });
  });

  it("gives repos registered before per-repo default branches main", () => {
    // Build a database at the migration before the repo default branch.
    const oldMigrations = join(dir, "..", "migrations-0015");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0016_repo_default_branch"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0015_task_base_branch");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(
      "insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/a', 'a', 0, 0)",
    );
    sqlite.close();

    opened = openDatabase(dir);
    expect(createRepositories(opened.db).repos.get("r1")?.defaultBranch).toBe("main");
  });

  it("adds an empty chat_messages table to an existing database", () => {
    // Build a database at the migration before the chat messages.
    const oldMigrations = join(dir, "..", "migrations-0016");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0017_chat_messages"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0016_repo_default_branch");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(
      "insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/a', 'a', 0, 0)",
    );
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.repos.get("r1")?.name).toBe("a");
    expect(r.chatMessages.list("r1", null)).toEqual([]);
    r.chatMessages.insert({ repoId: "r1", role: "user", text: "Hi" });
    expect(r.chatMessages.list("r1", null)).toHaveLength(1);
  });

  it("keeps existing chat messages as the repo's chat when adding task chats", () => {
    // Build a database at the migration before the task chats.
    const oldMigrations = join(dir, "..", "migrations-0021");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0022_chat_task"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0021_repo_reference_repos");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/a', 'a', 0, 0);
      insert into tasks (id, title, origin, repo_id, created_at, updated_at)
        values ('t1', 'Fix login', '{"kind":"free-text"}', 'r1', 0, 0);
      insert into chat_messages (id, repo_id, role, text, created_at)
        values ('m1', 'r1', 'user', 'Hi', 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const columns = opened.db.$client.prepare("pragma table_info(chat_messages)").all() as {
      name: string;
    }[];
    expect(columns.map((c) => c.name)).toContain("task_id");
    const r = createRepositories(opened.db);
    expect(r.chatMessages.list("r1", null).map((m) => m.id)).toEqual(["m1"]);
    expect(r.chatMessages.list("r1", "t1")).toEqual([]);
    r.chatMessages.insert({ repoId: "r1", taskId: "t1", role: "user", text: "Why?" });
    r.tasks.delete("t1");
    expect(r.chatMessages.list("r1", "t1")).toEqual([]);
    expect(r.chatMessages.list("r1", null).map((m) => m.id)).toEqual(["m1"]);
  });

  it("backfills step usage from the stored usage and result events", () => {
    // Build a database at the migration before the step usage columns.
    const oldMigrations = join(dir, "..", "migrations-0017");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0018_step_usage"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0017_chat_messages");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    const usage = (output: number, cost?: number) =>
      JSON.stringify({
        inputTokens: 1,
        outputTokens: output,
        cacheReadTokens: 10,
        cacheWriteTokens: 0,
        ...(cost !== undefined ? { costUsd: cost } : {}),
      });
    sqlite.exec(`
      insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/a', 'a', 0, 0);
      insert into tasks (id, title, origin, repo_id, created_at, updated_at)
        values ('t1', 'Fix login', '{"kind":"free-text"}', 'r1', 0, 0);
      insert into runs (id, task_id, number, created_at) values ('u1', 't1', 1, 0);
      insert into steps (id, run_id, stage, created_at)
        values ('claude', 'u1', 'implement', 0), ('summed', 'u1', 'implement', 0),
               ('none', 'u1', 'checks', 0);
    `);
    const insert = sqlite.prepare(
      "insert into step_events (step_id, seq, type, payload, created_at) values (?, ?, ?, ?, 0)",
    );
    const usageEvent = (output: number, cost?: number) =>
      `{"type":"usage","usage":${usage(output, cost)}}`;
    const resultEvent = (output: number, cost?: number) =>
      `{"type":"result","result":{"sessionId":"x","text":"ok","usage":${usage(output, cost)}}}`;
    // Claude: streamed usage undercounts output and carries no cost; the result has both.
    insert.run("claude", 1, "usage", usageEvent(3));
    insert.run("claude", 2, "usage", usageEvent(3));
    insert.run("claude", 3, "result", resultEvent(500, 0.05));
    // Events carrying cost: the result is the events' sum, cost included.
    insert.run("summed", 1, "usage", usageEvent(4, 0.01));
    insert.run("summed", 2, "usage", usageEvent(6, 0.02));
    insert.run("summed", 3, "result", resultEvent(10, 0.03));
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.steps.get("claude")).toMatchObject({
      inputTokens: 2,
      outputTokens: 500,
      cacheReadTokens: 20,
      cacheWriteTokens: 0,
      costUsd: 0.05,
    });
    const summed = r.steps.get("summed");
    expect(summed).toMatchObject({ inputTokens: 2, outputTokens: 10, cacheReadTokens: 20 });
    expect(summed?.costUsd).toBeCloseTo(0.03);
    expect(r.steps.get("none")).toMatchObject({ inputTokens: 0, outputTokens: 0, costUsd: null });
  });

  it("backfills PR task branches as unchecked and locks repos registered before agent trust", () => {
    // Build a database at the migration before agent trust.
    const oldMigrations = join(dir, "..", "migrations-0022");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0023_agent_trust"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0022_chat_task");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/app', 'app', 0, 0);
      insert into tasks (id, title, origin, mode, repo_id, created_at, updated_at)
        values ('pr', 'Review PR', '{"kind":"github-pr","url":"https://github.com/acme/app/pull/7","owner":"acme","repo":"app","number":7,"connectionId":null}', 'review', 'r1', 0, 0),
               ('free', 'Free', '{"kind":"free-text"}', NULL, 'r1', 1, 1);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.tasks.get("pr")?.prBranch).toBe("unchecked");
    expect(r.tasks.get("free")?.prBranch).toBeNull();
    expect(r.repos.get("r1")).toMatchObject({
      agentTrust: "locked",
      trustProjectMcp: false,
      trustProjectHooks: false,
    });
  });

  it("leaves repos registered before the Jira project mapping without a project", () => {
    // Build a database at the migration before the Jira project column.
    const oldMigrations = join(dir, "..", "migrations-0026");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0027_repo_jira_project"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0026_agent_efforts");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(
      `insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/app', 'app', 0, 0);`,
    );
    sqlite.close();

    opened = openDatabase(dir);
    expect(createRepositories(opened.db).repos.get("r1")?.jiraProject).toBeNull();
  });

  it("gives repos registered before per-CLI environments none", () => {
    const oldMigrations = join(dir, "..", "migrations-0032");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0033_repo_cli_env"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0032_task_worktree_removed");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(
      `insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/app', 'app', 0, 0);`,
    );
    sqlite.close();

    opened = openDatabase(dir);
    expect(createRepositories(opened.db).repos.get("r1")?.cliEnv).toEqual({});
  });

  it("creates the memories table with its full-text index kept in sync by triggers", () => {
    opened = openDatabase(dir);
    const sqlite = opened.db.$client;
    const tables = sqlite
      .prepare("select name from sqlite_master where type = 'table' order by name")
      .pluck()
      .all();
    expect(tables).toEqual(expect.arrayContaining(["memories", "memories_fts"]));
    const columns = sqlite.prepare("select name from pragma_table_info('memories')").pluck().all();
    expect(columns).toContain("awaiting_merge");

    const matches = (q: string) =>
      sqlite
        .prepare(
          "select memories.id from memories_fts join memories on memories.rowid = memories_fts.rowid where memories_fts match ?",
        )
        .pluck()
        .all(q);
    sqlite.exec(
      `insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/app', 'app', 0, 0);
       insert into memories (id, repo_id, kind, text, files, created_at, updated_at)
         values ('m1', 'r1', 'pitfall', 'Run codegen first', '["gen.ts"]', 0, 0);`,
    );
    expect(matches("codegen")).toEqual(["m1"]);
    expect(matches("gen")).toEqual(["m1"]);
    sqlite.exec("update memories set text = 'Run migrations first' where id = 'm1'");
    expect(matches("codegen")).toEqual([]);
    expect(matches("migrations")).toEqual(["m1"]);
    sqlite.exec("delete from memories where id = 'm1'");
    expect(matches("migrations")).toEqual([]);
  });

  it("keeps the backlog's pick order when priority is dropped", () => {
    // Build a database at the migration before the backlog priority was dropped.
    const oldMigrations = join(dir, "..", "migrations-0019");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0020_drop_backlog_priority"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0019_ci_watch");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, created_at, updated_at)
        values ('r1', '/code/a', 'a', 0, 0), ('r2', '/code/b', 'b', 0, 0);
      insert into backlog_items (id, repo_id, title, origin, priority, position, created_at, updated_at)
        values ('normal0', 'r1', 'Normal 0', '{"kind":"free-text"}', 'normal', 0, 0, 0),
               ('high', 'r1', 'High', '{"kind":"free-text"}', 'high', 5, 1, 1),
               ('low', 'r1', 'Low', '{"kind":"free-text"}', 'low', 1, 2, 2),
               ('normal2', 'r1', 'Normal 2', '{"kind":"free-text"}', 'normal', 2, 3, 3),
               ('other', 'r2', 'Other', '{"kind":"free-text"}', 'low', 7, 4, 4);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const columns = opened.db.$client.pragma("table_info(backlog_items)") as { name: string }[];
    expect(columns.map((c) => c.name)).not.toContain("priority");
    const r = createRepositories(opened.db);
    const position = (id: string) => r.backlogItems.get(id)?.position;
    expect(["high", "normal0", "normal2", "low"].map(position)).toEqual([0, 1, 2, 3]);
    expect(position("other")).toBe(0);
  });

  it("copies each repo's reference repos onto its tasks, and leaves backlog items following the repo", () => {
    // Build a database at the migration before per-task reference repos.
    const oldMigrations = join(dir, "..", "migrations-0023");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0024_task_reference_repos"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0023_agent_trust");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, reference_repo_ids, created_at, updated_at)
        values ('app', '/code/app', 'app', '["lib"]', 0, 0), ('lib', '/code/lib', 'lib', '[]', 0, 0);
      insert into tasks (id, title, origin, repo_id, created_at, updated_at)
        values ('t1', 'In app', '{"kind":"free-text"}', 'app', 0, 0),
               ('t2', 'In lib', '{"kind":"free-text"}', 'lib', 1, 1);
      insert into backlog_items (id, repo_id, title, origin, created_at, updated_at)
        values ('b1', 'app', 'Later', '{"kind":"free-text"}', 0, 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.tasks.get("t1")?.referenceRepoIds).toEqual(["lib"]);
    expect(r.tasks.get("t2")?.referenceRepoIds).toEqual([]);
    expect(r.backlogItems.get("b1")?.referenceRepoIds).toBeNull();
  });

  it("gives tasks from before 0035_task_local_branch_parallel no local branch and not parallel", () => {
    // Build a database at the migration before the local branch and parallel columns.
    const oldMigrations = join(dir, "..", "migrations-0034");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0034_task_subtasks") + 1,
    );
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.exec(`
      insert into repos (id, path, name, created_at, updated_at) values ('r1', '/code/app', 'app', 0, 0);
      insert into tasks (id, title, origin, repo_id, created_at, updated_at)
        values ('t1', 'Fix login', '{"kind":"github-pr","url":"https://github.com/acme/web/pull/7","owner":"acme","repo":"web","number":7,"connectionId":null}', 'r1', 0, 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const task = createRepositories(opened.db).tasks.get("t1");
    expect(task).toMatchObject({ localBranch: null, parallel: false });
  });

  it("drops OpenCode from an existing database", () => {
    // Build a database at the migration before OpenCode was removed.
    const oldMigrations = join(dir, "..", "migrations-0037");
    cpSync(MIGRATIONS_DIR, oldMigrations, { recursive: true });
    const journalPath = join(oldMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.slice(
      0,
      journal.entries.findIndex((e) => e.tag === "0038_remove_opencode"),
    );
    expect(journal.entries.at(-1)?.tag).toBe("0037_exploration_issue");
    writeFileSync(journalPath, JSON.stringify(journal));

    mkdirSync(dir, { recursive: true });
    const sqlite = new Database(join(dir, DB_FILENAME));
    migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    const envAction = (id: string, appliedAt: string | null) =>
      JSON.stringify({
        kind: "update-repo-env",
        repoId: "oc",
        cli: "opencode",
        set: [{ name: "OPENCODE_X", value: "1" }],
        id,
        appliedAt,
      });
    const keptEnvAction = {
      kind: "update-repo-env",
      repoId: "oc",
      cli: "copilot",
      set: [{ name: "COPILOT_X", value: "1" }],
      id: "a3",
      appliedAt: null,
    };
    const stopAction = { kind: "stop-task", taskId: "t1", id: "a2", appliedAt: null };
    const actions = `[${envAction("a1", null)},${JSON.stringify(stopAction)}]`;
    const appliedActions = `[${envAction("a4", "2026-01-01T00:00:00.000Z")},${JSON.stringify(keptEnvAction)},${JSON.stringify(stopAction)}]`;
    sqlite.exec(`
      insert into repos (id, path, name, default_cli, cli_env, created_at, updated_at)
        values ('oc', '/code/oc', 'oc', 'opencode',
                '{"opencode":{"A":"1"},"claude":{"B":"2"},"copilot":{"C":"3"}}', 0, 0),
               ('cp', '/code/cp', 'cp', 'copilot', '{}', 0, 0);
      insert into agents (id, name, models, efforts, permission_overrides, created_at, updated_at)
        values ('a', 'Planner',
                '{"opencode":"anthropic/claude-opus-5-5","claude":"opus"}',
                '{"opencode":"high","copilot":"low"}',
                '{"opencode":{"allow":["bash(npm test*)"]},"claude":{"allow":["Read"]}}', 0, 0);
      insert into tasks (id, title, origin, repo_id, cli, agent_clis, created_at, updated_at)
        values ('t1', 'On OpenCode', '{"kind":"free-text"}', 'oc', 'opencode',
                '{"planner":"opencode","reviewer":"copilot"}', 0, 0),
               ('t2', 'In Copilot repo', '{"kind":"free-text"}', 'cp', 'opencode',
                '{"planner":"opencode"}', 0, 0),
               ('t3', 'Untouched', '{"kind":"free-text"}', 'cp', 'claude',
                '{"planner":"copilot"}', 0, 0);
      insert into backlog_items (id, repo_id, title, origin, agent_clis, created_at, updated_at)
        values ('b1', 'cp', 'Later', '{"kind":"free-text"}',
                '{"planner":"opencode","reviewer":"claude"}', 0, 0);
      insert into runs (id, task_id, number, created_at) values ('u1', 't1', 1, 0);
      insert into steps (id, run_id, stage, cli, session_id, created_at)
        values ('s1', 'u1', 'implement', 'opencode', 'ses_oc', 0),
               ('s2', 'u1', 'checks', 'claude', 'sess-claude', 0);
      insert into chat_messages (id, repo_id, role, text, actions, session_id, cli, created_at)
        values ('m1', 'oc', 'assistant', 'Set it.', '${actions}', 'ses_oc', 'opencode', 0),
               ('m2', 'oc', 'assistant', 'Again.', '${appliedActions}', 'sess-claude', 'claude', 1);
      insert into explorations (id, title, repo_ids, created_at, updated_at)
        values ('e1', 'Look around', '["oc"]', 0, 0);
      insert into exploration_messages (id, exploration_id, role, text, actions, session_id, cli, created_at)
        values ('x1', 'e1', 'assistant', 'Set it.', '${actions}', 'ses_oc', 'opencode', 0);
      insert into settings (key, value, updated_at)
        values ('quota', '{"opencode":{"pausedUntil":null,"strikes":1,"waiting":["t1"]},"claude":{"pausedUntil":null,"strikes":0,"waiting":[]}}', 0);
    `);
    sqlite.close();

    opened = openDatabase(dir);
    const r = createRepositories(opened.db);
    expect(r.repos.get("oc")).toMatchObject({
      defaultCli: "claude",
      cliEnv: { claude: { B: "2" }, copilot: { C: "3" } },
    });
    expect(r.repos.get("oc")?.cliEnv).not.toHaveProperty("opencode");
    expect(r.repos.list().map((repo) => repo.id)).toEqual(expect.arrayContaining(["oc", "cp"]));
    const agent = r.agents.list().find((a) => a.id === "a");
    expect(agent?.models).toEqual({ claude: "opus" });
    expect(agent?.efforts).toEqual({ copilot: "low" });
    expect(agent?.permissionOverrides).toEqual({ claude: { allow: ["Read"] } });
    // Tasks follow their repo's (new) default CLI.
    expect(r.tasks.get("t1")).toMatchObject({ cli: "claude", agentClis: { reviewer: "copilot" } });
    expect(r.tasks.get("t2")).toMatchObject({ cli: "copilot", agentClis: {} });
    expect(r.tasks.get("t3")).toMatchObject({ cli: "claude", agentClis: { planner: "copilot" } });
    expect(r.backlogItems.get("b1")?.agentClis).toEqual({ reviewer: "claude" });
    expect(r.steps.get("s1")).toMatchObject({ cli: null, sessionId: null });
    expect(r.steps.get("s2")).toMatchObject({ cli: "claude", sessionId: "sess-claude" });
    const chat = r.chatMessages.list("oc", null);
    expect(chat.map((m) => m.actions)).toEqual([[stopAction], [keptEnvAction, stopAction]]);
    for (const message of chat) {
      for (const action of message.actions) expect(chatActionSchema.parse(action)).toBeTruthy();
    }
    expect(r.chatMessages.latestSession("oc", null)).toEqual({
      sessionId: "sess-claude",
      cli: "claude",
    });
    expect(r.explorationMessages.list("e1").map((m) => m.actions)).toEqual([[stopAction]]);
    expect(r.explorationMessages.latestSession("e1")).toBeUndefined();
    expect(r.settings.get("quota")).toEqual({
      claude: { pausedUntil: null, strikes: 0, waiting: [] },
    });
  });
});
