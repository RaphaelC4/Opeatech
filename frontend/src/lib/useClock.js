import { useSyncExternalStore } from "react";

/**
 * A lint-clean wall-clock source: useClock() re-renders every ~20s with a
 * fresh timestamp (used for honest appeal-window countdowns).
 */
let now = Date.now();
const listeners = new Set();

const timer = setInterval(() => {
  now = Date.now();
  for (const fn of listeners) fn();
}, 20000);
timer.unref?.();

function subscribe(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useClock() {
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => now
  );
}
