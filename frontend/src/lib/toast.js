/** Toast bus: notify(message, type) from anywhere; <ToastHost /> renders. */

const listeners = new Set();
let toasts = [];
let seq = 0;

export const TOAST_ICONS = { success: "\u2713", error: "\u2717", info: "\u25CE" };

function emit() {
  for (const fn of listeners) fn(toasts);
}

export function notify(message, type = "info") {
  const id = ++seq;
  toasts = [...toasts, { id, message, type }];
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, 3800);
}

export function subscribeToasts(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
