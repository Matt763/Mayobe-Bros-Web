import { describe, it, expect, beforeEach } from 'vitest';
import { rememberPublish, readLastPublish, clearLastPublish, readLastLive, failedAlert, publishOwner, LAST_PUBLISH_KEY } from '../src/renderer/lib/lastPublish';

class Mem {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}
const OID = 'a'.repeat(40);
let s: Mem;
beforeEach(() => {
  s = new Mem();
});

describe('last publish', () => {
  it("is kept per user id under mb-admin-last-publish; one user never reads another's", () => {
    rememberPublish(5, { oid: OID, title: 'Mine', slug: 'mine', at: 1000 }, s);
    expect(LAST_PUBLISH_KEY).toBe('mb-admin-last-publish');
    expect(s.getItem(LAST_PUBLISH_KEY)).toContain('Mine');
    expect(readLastPublish(5, s)).toEqual({ oid: OID, title: 'Mine', slug: 'mine', at: 1000 });
    expect(readLastPublish(6, s)).toBeNull();
    rememberPublish(6, { oid: 'b'.repeat(40), title: 'Theirs', slug: 'theirs', at: 2000 }, s);
    expect(readLastPublish(5, s)?.title).toBe('Mine');
    clearLastPublish(6, 3000, s);
    expect(readLastPublish(6, s)).toBeNull();
    expect(readLastPublish(5, s)?.title).toBe('Mine');
  });
  it('clearing on live keeps when and what went live, for the Last publish card', () => {
    rememberPublish(5, { oid: OID, title: 'Mine', slug: 'mine', at: 1000 }, s);
    clearLastPublish(5, 4000, s);
    expect(readLastPublish(5, s)).toBeNull();
    expect(readLastLive(5, s)).toEqual({ title: 'Mine', slug: 'mine', at: 4000 });
    expect(readLastLive(6, s)).toBeNull();
  });
  it('broken or foreign stored data reads as nothing; a refusing storage never throws', () => {
    s.setItem(LAST_PUBLISH_KEY, '{nope');
    expect(readLastPublish(5, s)).toBeNull();
    s.setItem(LAST_PUBLISH_KEY, JSON.stringify({ 5: { last: { oid: 'short', title: 1 } } }));
    expect(readLastPublish(5, s)).toBeNull();
    const bad = {
      getItem: (): string | null => {
        throw new Error('x');
      },
      setItem: () => {
        throw new Error('x');
      },
      removeItem: () => {},
    };
    expect(() => rememberPublish(5, { oid: OID, title: 'T', slug: 't', at: 1 }, bad)).not.toThrow();
    expect(readLastPublish(5, bad)).toBeNull();
  });
});

describe('failedAlert', () => {
  const last = { oid: OID, title: 'How to plan a week', slug: 'how-to-plan', at: 1 };
  it('a failed status gives the alert with the title and the slug', () => {
    const a = failedAlert({ stage: 'failed', etaSeconds: null }, last);
    expect(a).toEqual({ text: 'Publishing “How to plan a week” failed. The site still shows the previous version.', slug: 'how-to-plan' });
  });
  it('live, building, no status or no publish give null', () => {
    expect(failedAlert({ stage: 'live', etaSeconds: null }, last)).toBeNull();
    expect(failedAlert({ stage: 'building', etaSeconds: 30 }, last)).toBeNull();
    expect(failedAlert(null, last)).toBeNull();
    expect(failedAlert({ stage: 'failed', etaSeconds: null }, null)).toBeNull();
  });
  it('an untitled post still reads well', () => {
    expect(failedAlert({ stage: 'failed', etaSeconds: null }, { ...last, title: '' })?.text).toBe('Publishing “Untitled post” failed. The site still shows the previous version.');
  });
});

// Two websites, never mixed: each website has its own "last publish" for a person. The Dashboard of one website must never ask
// about, show, or raise an alert for a post that was published on the other.
describe('the last publish of each website', () => {
  const OTHER = 'b'.repeat(40);

  it('the first website keeps the key it had (the person\'s id); every other website has its own', () => {
    expect(publishOwner(5, '')).toBe('5');
    expect(publishOwner(5, 'wildlife')).toBe('5@wildlife');
    expect(publishOwner(5, 'wildlife')).not.toBe(publishOwner(51, 'wildlife'));
  });

  it('one website never reads, clears or overwrites the other\'s', () => {
    const first = publishOwner(5, '');
    const second = publishOwner(5, 'wildlife');
    rememberPublish(first, { oid: OID, title: 'A post of the first website', slug: 'first', at: 1000 }, s);
    expect(readLastPublish(second, s)).toBe(null);
    expect(readLastLive(second, s)).toBe(null);

    rememberPublish(second, { oid: OTHER, title: 'Lions', slug: 'lions', at: 2000 }, s);
    expect(readLastPublish(first, s)?.title).toBe('A post of the first website');
    expect(readLastPublish(second, s)?.title).toBe('Lions');

    clearLastPublish(second, 3000, s); // the second website's publish went live
    expect(readLastPublish(second, s)).toBe(null);
    expect(readLastLive(second, s)).toEqual({ title: 'Lions', slug: 'lions', at: 3000 });
    // the first website's is untouched: still waiting for its own build
    expect(readLastPublish(first, s)?.oid).toBe(OID);
    expect(readLastLive(first, s)).toBe(null);
  });

  it('what was kept before there were several websites still belongs to the first one', () => {
    s.setItem(LAST_PUBLISH_KEY, JSON.stringify({ 5: { last: { oid: OID, title: 'Old', slug: 'old', at: 1 } } }));
    expect(readLastPublish(publishOwner(5, ''), s)?.title).toBe('Old');
    expect(readLastPublish(publishOwner(5, 'wildlife'), s)).toBe(null);
  });
});
