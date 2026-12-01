import { useNavigate, useRouter } from "@tanstack/react-router";
import { createContext, useCallback, useContext } from "react";
import { keepModeSearch } from "./discover";

/**
 * Whether the mode layer (Work or Discover, router.tsx) a component sits in is the one showing.
 * Outside any layer, e.g. in the top bar, it always is.
 */
export const ModeLayerContext = createContext(true);

/** True when this component's mode layer shows; page hotkeys listen only then. */
export function useModeLayerActive(): boolean {
  return useContext(ModeLayerContext);
}

type Navigate = ReturnType<typeof useNavigate>;

/**
 * `navigate` for navigations in a layer that can fire without the user acting there (a deleted
 * task, a finished mutation, data arriving). While the layer shows it is plain `navigate`. While
 * it is hidden under Discover it replaces the entry and keeps Discover's search params, so the
 * Work route underneath changes and Discover stays on screen. New data-driven Work navigations
 * must use this, or they pull the user out of Discover.
 */
export function useLayerNavigate(): Navigate {
  const navigate = useNavigate();
  const router = useRouter();
  const active = useModeLayerActive();
  const layerNavigate = useCallback(
    (options: Parameters<Navigate>[0]) => {
      if (active) return navigate(options);
      const prev = router.state.location.search;
      const next = (options as { search?: unknown }).search;
      return navigate({
        ...options,
        replace: true,
        search: (current: object) => {
          const resolved =
            typeof next === "function"
              ? (next as (s: object) => object)(current)
              : next === true
                ? current
                : next === undefined
                  ? {}
                  : (next as object);
          return keepModeSearch(prev, resolved);
        },
      } as Parameters<Navigate>[0]);
    },
    [active, navigate, router],
  );
  return layerNavigate as Navigate;
}
