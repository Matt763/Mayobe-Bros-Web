// Clearing the clipboard after a secret was copied (Electron review 2026-12-14, I2). A temporary password, an invitation key or
// the authenticator seed would otherwise sit on the system clipboard (and in clipboard history) until something else is
// copied. After CLEAR_MS the clipboard is cleared, but only if it still holds the same value: if the person copied something
// else in the meantime, that is theirs and is left alone. Only type-level dependencies, so the tests run in plain Node.
export const CLEAR_MS = 60_000;

// (Electron's clipboard may answer with a promise in newer versions, so reads and writes are awaited.)
export interface ClipboardLike {
  writeText(text: string): void | Promise<void>;
  readText(): string | Promise<string>;
  clear(): void | Promise<void>;
}
export interface Timers {
  set(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

const REAL: Timers = { set: (f, ms) => setTimeout(f, ms), cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export function createClipboardGuard(clipboard: ClipboardLike, timers: Timers = REAL, ms = CLEAR_MS) {
  let pending: { handle: unknown; text: string } | null = null;

  const clearIfSame = async (text: string): Promise<void> => {
    try {
      if ((await clipboard.readText()) === text) await clipboard.clear();
    } catch {
      /* no clipboard access right now: nothing to clear */
    }
  };
  const drop = () => {
    if (pending) timers.cancel(pending.handle);
    pending = null;
  };

  return {
    /** Writes `text`. A secret is cleared after CLEAR_MS (one timer: a newer copy replaces the older one). */
    copy(text: string, secret = false): void {
      void clipboard.writeText(text);
      drop();
      if (!secret) return;
      const handle = timers.set(() => {
        pending = null;
        void clearIfSame(text);
      }, ms);
      pending = { handle, text };
    },
    /** The app locks, signs out or quits: a secret still waiting is cleared now (if still on the clipboard). */
    flush(): void {
      if (!pending) return;
      const { text } = pending;
      drop();
      void clearIfSame(text);
    },
    pending: () => pending !== null,
  };
}
