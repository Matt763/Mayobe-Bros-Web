import { describe, it, expect } from 'vitest';
import { createAnswerGuard } from '../src/renderer/lib/freshAnswer';

describe('createAnswerGuard', () => {
  it('applies an answer for the same person', () => {
    const g = createAnswerGuard(() => 1);
    expect(g.begin()()).toBe(true);
  });
  it('ignores a late answer for user A after user B signs in', async () => {
    let user: number | null = 1;
    const g = createAnswerGuard(() => user);
    const ok = g.begin();
    let release!: () => void;
    const late = new Promise<void>((r) => (release = r));
    user = null;
    user = 2;
    release();
    await late;
    expect(ok()).toBe(false);
  });
  it('ignores an older request when a newer one began', () => {
    const g = createAnswerGuard(() => 1);
    const first = g.begin();
    const second = g.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
  it('ignores when nobody is signed in', () => {
    const g = createAnswerGuard(() => null);
    expect(g.begin()()).toBe(false);
  });
});
