import { lazyRouteComponent } from "@tanstack/react-router";

/** Discover in its own chunk: the root layout mounts it the first time Discover opens. */
export const Discover = lazyRouteComponent(() => import("./routes/Discover"), "Discover");
