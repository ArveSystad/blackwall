import type { ExplorationIssue, RepoView } from "@blackwall/shared";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { filterIssueChoices, issueChoices, type IssueChoice } from "../discover";
import {
  issuesRefreshSeconds,
  repoIssuesQuery,
  repoJiraIssuesQuery,
  settingsQuery,
} from "../query";
import { EmptyState } from "./EmptyState";
import { Button } from "./ui/button";
import { Tag } from "./ui/chip";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";
import { ErrorText } from "./ui/field";
import { Input } from "./ui/input";

/**
 * Pick one open issue of the exploration's scope repos to attach: its full details then go into
 * every turn. Lists the same GitHub and Jira issues the Backlog does, grouped by repo; picking a
 * row attaches it and closes. A failed attach keeps the dialog open with the error.
 */
export function AttachIssueDialog({
  repos,
  onAttach,
  onClose,
}: {
  /** The live scope repos, home first. */
  repos: readonly RepoView[];
  /** Resolves to an error message when the attach failed, else null. */
  onAttach: (issue: ExplorationIssue) => Promise<string | null>;
  onClose: () => void;
}) {
  const settings = useQuery(settingsQuery);
  const refresh = issuesRefreshSeconds(settings.data);
  const github = useQueries({
    queries: repos.map((repo) => repoIssuesQuery(repo.id, refresh)),
  });
  const jira = useQueries({
    queries: repos.map((repo) => repoJiraIssuesQuery(repo.id, repo.jiraProject, refresh)),
  });
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A disabled Jira query (no project) stays pending; it has nothing to wait for.
  const loading =
    github.some((q) => q.isPending) ||
    jira.some((q, i) => q.isPending && repos[i]!.jiraProject !== null);
  const failed = [...github, ...jira].find((q) => q.isError)?.error;
  const hostErrors = [...github, ...jira].flatMap((q) => q.data?.errors ?? []);
  const groups = repos
    .map((repo, i) => ({
      repo,
      rows: filterIssueChoices(
        issueChoices(repo, github[i]?.data?.issues ?? [], jira[i]?.data?.issues ?? []),
        query,
      ),
    }))
    .filter((group) => group.rows.length > 0);

  async function attach(choice: IssueChoice) {
    const id = `${choice.repoId}:${choice.key}`;
    setPending(id);
    setError(null);
    const failure = await onAttach(choice.issue);
    setPending(null);
    if (failure === null) onClose();
    else setError(failure);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[640px]">
        <div className="flex min-h-0 flex-col gap-2 px-5 pt-[18px] pb-4">
          <DialogTitle>Attach issue</DialogTitle>
          <DialogDescription className="m-0 text-pretty">
            The attached issue's description and comments go into every message of this exploration
            until you remove it.
          </DialogDescription>
          <Input
            autoFocus
            aria-label="Filter issues"
            placeholder="Filter by key, title or label"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="flex max-h-[420px] min-h-[160px] flex-col overflow-auto">
            {groups.length > 0 ? (
              groups.map(({ repo, rows }) => (
                <section key={repo.id} aria-label={repo.name} className="flex flex-col py-1">
                  <h3 className="m-0 px-1 py-1 text-label text-muted-foreground uppercase">
                    {repo.name}
                  </h3>
                  <ul className="m-0 flex list-none flex-col p-0">
                    {rows.map((row) => {
                      const id = `${row.repoId}:${row.key}`;
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            disabled={pending !== null}
                            onClick={() => void attach(row)}
                            className="flex w-full min-w-0 items-center gap-2 px-1.5 py-1.5 text-left text-body text-foreground hover:bg-muted focus-visible:bg-muted disabled:opacity-60"
                          >
                            <span className="mono shrink-0 text-muted-foreground">{row.key}</span>
                            <span className="min-w-0 flex-1 truncate">{row.title}</span>
                            {row.labels.slice(0, 3).map((label) => (
                              <Tag key={label}>{label}</Tag>
                            ))}
                            {pending === id && (
                              <span className="shrink-0 text-meta text-muted-foreground">
                                Attaching…
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            ) : loading ? (
              <EmptyState key="loading" role="status" title="Pulling issues…" />
            ) : failed ? (
              <EmptyState key="error" role="alert" title="Could not load issues">
                {failed.message}
              </EmptyState>
            ) : query.trim() !== "" ? (
              <EmptyState key="no-match" title="No issue matches the filter" />
            ) : (
              <EmptyState key="empty" title="No open issues to attach">
                {hostErrors.length > 0
                  ? hostErrors.map((e) => `${e.host}: ${e.message}`).join(" · ")
                  : "Repos in scope need a GitHub token or a Jira project to list issues."}
              </EmptyState>
            )}
          </div>
        </div>
        <DialogFooter>
          {error && <ErrorText className="mr-auto">{error}</ErrorText>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
