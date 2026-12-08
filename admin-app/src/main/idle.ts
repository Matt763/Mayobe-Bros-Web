// Locks the app after 15 minutes of system idle or when the computer locks. The token stays in main; unlocking needs
// the password again (POST /v1/auth/unlock). Only type imports from 'electron', so the tests run in plain Node.
import type { PowerMonitor } from 'electron';

export const IDLE_LIMIT_S = 900;
const POLL_MS = 15_000;

export interface IdleDeps {
  powerMonitor: Pick<PowerMonitor, 'getSystemIdleTime'> & { on(e: 'lock-screen', fn: () => void): unknown; removeListener(e: 'lock-screen', fn: () => void): unknown };
  /** Locks the session and tells the windows (app:locked). */
  onLock: () => void;
  isLocked: () => boolean;
  isSignedIn: () => boolean;
}

/** Starts watching; returns a stop function. */
export function startIdleLock({ powerMonitor, onLock, isLocked, isSignedIn }: IdleDeps): () => void {
  const lock = () => {
    if (isSignedIn() && !isLocked()) onLock();
  };
  const timer = setInterval(() => {
    if (powerMonitor.getSystemIdleTime() >= IDLE_LIMIT_S) lock();
  }, POLL_MS);
  timer.unref?.();
  powerMonitor.on('lock-screen', lock);
  return () => {
    clearInterval(timer);
    powerMonitor.removeListener('lock-screen', lock);
  };
}
