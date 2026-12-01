import { createContext, useContext } from "react";

/**
 * The TopBar's slot for the open exploration's scope (router.tsx). Discover portals its scope
 * into it; the slot shows only while Discover does. Null until the element mounts.
 */
export const TopBarSlotContext = createContext<HTMLElement | null>(null);

/** The TopBar scope slot element, or null while it is not mounted yet. */
export function useTopBarSlot(): HTMLElement | null {
  return useContext(TopBarSlotContext);
}
