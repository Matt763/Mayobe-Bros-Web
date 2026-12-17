import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { startIdleLock, IDLE_LIMIT_S } from '../src/main/idle';

afterEach(() => vi.useRealTimers());

function monitor(idle = 0) {
  const m = Object.assign(new EventEmitter(), { idle, getSystemIdleTime: () => m.idle });
  return m;
}

describe('idle lock', () => {
  it('locks after 900 s of system idle, once', () => {
    vi.useFakeTimers();
    expect(IDLE_LIMIT_S).toBe(900);
    const m = monitor(10);
    let locked = false;
    const onLock = vi.fn(() => { locked = true; });
    const stop = startIdleLock({ powerMonitor: m, onLock, isLocked: () => locked, isSignedIn: () => true });
    vi.advanceTimersByTime(60_000);
    expect(onLock).not.toHaveBeenCalled();
    m.idle = 900;
    vi.advanceTimersByTime(60_000);
    expect(onLock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(onLock).toHaveBeenCalledTimes(1);
    stop();
  });

  it('locks when the computer locks, but not when nobody is signed in', () => {
    const m = monitor();
    const onLock = vi.fn();
    let signedIn = false;
    const stop = startIdleLock({ powerMonitor: m, onLock, isLocked: () => false, isSignedIn: () => signedIn });
    m.emit('lock-screen');
    expect(onLock).not.toHaveBeenCalled();
    signedIn = true;
    m.emit('lock-screen');
    expect(onLock).toHaveBeenCalledTimes(1);
    stop();
    m.emit('lock-screen');
    expect(onLock).toHaveBeenCalledTimes(1);
  });
});
