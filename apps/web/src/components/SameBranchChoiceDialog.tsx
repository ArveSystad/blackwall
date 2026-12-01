import type { Task } from "@blackwall/shared";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";
import { Kbd } from "./ui/kbd";

/**
 * Asks whether a new task on a pull request or issue that another task is
 * already working on runs now, alongside it, or waits until it stops running.
 * Esc cancels; Enter waits.
 */
export function SameBranchChoiceDialog({
  busy,
  subject,
  onChoose,
  onClose,
}: {
  /** The queued or running tasks on the same pull request or issue. */
  busy: readonly Pick<Task, "id" | "title" | "status">[];
  /** What the tasks share. */
  subject: "pull request" | "issue";
  /** True: run now; false: wait for them. */
  onChoose: (parallel: boolean) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[420px]">
        <div className="flex flex-col gap-2 px-5 pt-[18px] pb-4">
          <DialogTitle>Another task is working on this {subject}</DialogTitle>
          <DialogDescription className="m-0 text-pretty">
            The new task can wait until {busy.length === 1 ? "it stops" : "they stop"} running, or
            run now in its own worktree.{" "}
            {subject === "issue"
              ? "Either way it gets its own branch and pull request."
              : "Running both at once can make their pushes conflict."}
          </DialogDescription>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
            {busy.map((task) => (
              <li key={task.id} className="flex min-w-0 gap-2">
                <span className="truncate">{task.title}</span>
                <span className="shrink-0 font-mono text-muted-foreground">{task.status}</span>
              </li>
            ))}
          </ul>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="ghost" onClick={() => onChoose(true)}>
            Run now
          </Button>
          <Button autoFocus onClick={() => onChoose(false)}>
            Wait for it to finish
            <Kbd aria-hidden="true">↵</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
