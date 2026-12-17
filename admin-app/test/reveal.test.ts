// The reveal action (lib/reveal.ts): children rise in once, 40 ms apart, at most 8 staggered; nothing under reduced
// motion; destroy cancels what still runs. Fake elements with an animate() spy (the tests run in Node).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reveal, riseOnce } from '../src/renderer/lib/reveal';

type Call = { frames: Keyframe[]; opts: KeyframeAnimationOptions; cancel: ReturnType<typeof vi.fn> };

function el(n: number) {
  const calls: Call[] = [];
  const children = Array.from({ length: n }, () => ({
    animate: vi.fn((frames: Keyframe[], opts: KeyframeAnimationOptions) => {
      const cancel = vi.fn();
      calls.push({ frames, opts, cancel });
      return { cancel, playState: 'running' };
    }),
  }));
  return { node: { children } as unknown as HTMLElement, calls };
}

function motion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q }));
}

afterEach(() => vi.unstubAllGlobals());

describe('reveal', () => {
  it('rises the first 8 children 40 ms apart and the rest together', () => {
    motion(false);
    const { node, calls } = el(11);
    reveal(node);
    expect(calls.map((c) => c.opts.delay)).toEqual([0, 40, 80, 120, 160, 200, 240, 280, 280, 280, 280]);
    for (const c of calls) {
      expect(c.opts.duration).toBe(320);
      expect(c.opts.fill).toBe('backwards');
      expect(c.frames[0]).toMatchObject({ opacity: 0, transform: 'translateY(10px)' });
      expect(c.frames[c.frames.length - 1]).toMatchObject({ opacity: 1 });
    }
  });
  it('takes its own step and maximum', () => {
    motion(false);
    const { node, calls } = el(5);
    reveal(node, { step: 20, max: 3 });
    expect(calls.map((c) => c.opts.delay)).toEqual([0, 20, 40, 40, 40]);
  });
  it('animates only transform and opacity', () => {
    motion(false);
    const { node, calls } = el(2);
    reveal(node);
    for (const c of calls) for (const f of c.frames) for (const k of Object.keys(f)) expect(['opacity', 'transform', 'offset', 'easing']).toContain(k);
  });
  it('does nothing under reduced motion', () => {
    motion(true);
    const { node, calls } = el(4);
    reveal(node);
    expect(calls).toHaveLength(0);
  });
  it('does nothing when switched off (content that was already on screen)', () => {
    motion(false);
    const { node, calls } = el(4);
    reveal(node, { off: true });
    expect(calls).toHaveLength(0);
  });
  it('with pick, animates what the selectors find, in their order, and skips a selector that finds nothing', () => {
    motion(false);
    const order: string[] = [];
    const mk = (name: string) => ({ animate: vi.fn((_f: Keyframe[], o: KeyframeAnimationOptions) => (order.push(`${name}@${o.delay}`), { cancel: vi.fn() })) });
    const found: Record<string, unknown> = { '.side': mk('side'), '.topbar': mk('top'), '.page': mk('page') };
    const node = { children: [], querySelector: (s: string) => found[s] ?? null } as unknown as HTMLElement;
    reveal(node, { pick: ['.side', '.missing', '.topbar', '.page'] });
    expect(order).toEqual(['side@0', 'top@40', 'page@80']);
  });
  it('riseOnce lets the first mount after a load rise, once, and only inside its window', () => {
    let t = 1000;
    const r = riseOnce(1500, () => t);
    expect(r.take()).toBe(false); // nothing loaded yet
    r.arm();
    t += 200;
    expect(r.take()).toBe(true);
    expect(r.take()).toBe(false); // a filter bringing the list back: no second rise
    r.arm();
    t += 1600;
    expect(r.take()).toBe(false); // too late
  });
  it('destroy cancels the animations', () => {
    motion(false);
    const { node, calls } = el(3);
    const a = reveal(node);
    a.destroy();
    for (const c of calls) expect(c.cancel).toHaveBeenCalledTimes(1);
  });
});
