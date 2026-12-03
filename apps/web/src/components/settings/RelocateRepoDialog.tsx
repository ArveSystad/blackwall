import { repoRelocateInputSchema, type Repo, type RepoView, type Task } from "@blackwall/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { relocateRepo } from "../../api";
import { isModKey, modKeyLabel } from "../../keyboard";
import { queryKeys } from "../../query";
import { sessionResetTasks } from "../../repo-rename";
import { errorMessage } from "../../settings-forms";
import { WarnIcon } from "../icons";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/dialog";
import { ErrorText, Field } from "../ui/field";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";

/**
 * Points a repo at the folder the user moved or renamed it to on disk. The
 * repo keeps its notes, backlog, chats and tasks; its task worktrees follow.
 */
export function RelocateRepoDialog({
  repo,
  tasks,
  onClose,
  onRelocated,
}: {
  repo: RepoView;
  tasks: readonly Task[];
  onClose: () => void;
  onRelocated: (repo: Repo) => void;
}) {
  const queryClient = useQueryClient();
  const [path, setPath] = useState(repo.path);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetTasks] = useState(() => sessionResetTasks(repo, tasks));

  const parsed = repoRelocateInputSchema.safeParse({ path });

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (pending || !parsed.success) return;
    setPending(true);
    setError(null);
    try {
      const next = await relocateRepo(repo.id, parsed.data.path);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.repos }),
        queryClient.invalidateQueries({ queryKey: queryKeys.tasks }),
        queryClient.invalidateQueries({ queryKey: queryKeys.repoSync(repo.id) }),
      ]);
      onRelocated(next);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[560px]">
        <form
          onSubmit={(event) => void submit(event)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && isModKey(event.nativeEvent)) {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <div className="flex flex-col gap-3.5 px-5 pt-[18px] pb-[18px]">
            <DialogTitle>Change path</DialogTitle>
            <DialogDescription className="m-0 text-pretty">
              Moved or renamed <span className="mono text-foreground-strong">{repo.name}</span>'s
              folder yourself? Point blackwall at where it is now. Its notes, backlog, chats,
              Discover conversations, tasks and settings stay with it. The{" "}
              <span className="mono text-foreground-strong">.worktrees</span> folder next to the old
              location moves along. Nothing is renamed on GitHub.
            </DialogDescription>
            <Field label="New path">
              <Input
                className="mono"
                autoFocus
                required
                spellCheck={false}
                value={path}
                onChange={(event) => setPath(event.target.value)}
              />
            </Field>
            {resetTasks.length > 0 && (
              <div
                role="note"
                className="bw-chamfer flex items-start gap-2 bg-sev-medium/8 px-3 py-2.5 text-sev-medium [--bw-chamfer-line:color-mix(in_oklab,var(--sev-medium)_45%,transparent)]"
              >
                <WarnIcon size="lg" className="mt-0.5 shrink-0" />
                <span className="text-foreground">
                  These tasks will start their next agent step in a fresh session:{" "}
                  {resetTasks.map((task) => task.title).join(", ")}
                </span>
              </div>
            )}
          </div>
          <DialogFooter className="justify-start">
            {error ? (
              <ErrorText>{error}</ErrorText>
            ) : (
              <span className="text-[11.5px] text-faint">
                The folder must be the same repo, with the same origin.
              </span>
            )}
            <span className="flex-1" />
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={pending || !parsed.success}>
              {pending ? "Changing…" : "Change path"}
              <Kbd onFill aria-hidden="true">
                {modKeyLabel("↵")}
              </Kbd>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
