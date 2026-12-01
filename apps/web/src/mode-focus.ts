/** A mode the Work | Discover switch (ModeSwitch.tsx) opens. */
export type Mode = "work" | "discover";

/**
 * The mode whose switch should take focus once it shows. Activating a switch link makes its own
 * layer inert, which would drop focus to `<body>`; the same link in the layer that opens takes it
 * instead. Root (router.tsx) focuses the Work layer when Work opens with no switch (Settings,
 * Stats) and clears a request left for a mode that is no longer showing.
 */
let pendingModeFocus: Mode | null = null;

/** Asks the switch of `mode` to take focus once that mode shows. */
export function requestModeFocus(mode: Mode): void {
  pendingModeFocus = mode;
}

/** The pending mode focus request, if any. */
export function peekModeFocus(): Mode | null {
  return pendingModeFocus;
}

/** True, clearing the request, when a focus request for `mode` is pending. */
export function takeModeFocus(mode: Mode): boolean {
  if (pendingModeFocus !== mode) return false;
  pendingModeFocus = null;
  return true;
}

/** Drops any pending request. */
export function clearModeFocus(): void {
  pendingModeFocus = null;
}
