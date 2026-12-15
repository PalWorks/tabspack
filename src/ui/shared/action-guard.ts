// SPDX-License-Identifier: AGPL-3.0-only
/**
 * One action at a time on a page. A second press of Open, Save, Combine or
 * Copy to while the first still runs would open, save or send everything
 * twice, so it is ignored until the first one ends, however it ends.
 *
 * No DOM here: the page paints the busy control from `current`, which keeps
 * this testable without a browser.
 */
export interface ActionGuard {
  /** The key of the action running now, or null. */
  readonly current: string | null;
  /**
   * Runs `task` unless another action runs. True when it ran. A task that
   * throws still frees the guard, and the error goes on to the caller.
   */
  run(key: string, task: () => Promise<void>, hooks?: { start?: () => void; end?: () => void }): Promise<boolean>;
}

export function actionGuard(): ActionGuard {
  let current: string | null = null;
  return {
    get current() {
      return current;
    },
    async run(key, task, hooks = {}) {
      if (current !== null) return false;
      current = key;
      try {
        hooks.start?.();
        await task();
        return true;
      } finally {
        current = null;
        hooks.end?.();
      }
    },
  };
}
