// Autosave: 3 s after the last change, the text kept on this computer until the server confirms (Review Focus 3).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { draftPrefix } from '../src/renderer/lib/sites';
import { autosave, storageKey, setDraftPrefix, NEW_DRAFT, readStored, clearAllDrafts, hasUnsaved, restorePlan, firstChange, AUTOSAVE_TEXT, type KeyValueStore, type Stored } from '../src/renderer/lib/autosave';
import type { CallResult } from '../src/shared/ipc';

class MemStore implements KeyValueStore {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
}

const snap = (body: string) => ({ data: { title: 'Habari' }, body, slug: 'habari' });
let storage: MemStore;
let onlineCb: (() => void) | null;
const online = { on: (cb: () => void) => { onlineCb = cb; return () => { onlineCb = null; }; } };

beforeEach(() => {
  vi.useFakeTimers();
  storage = new MemStore();
  onlineCb = null;
});
afterEach(() => vi.useRealTimers());

function make(save: (p: unknown) => Promise<CallResult>, rev = 3) {
  return autosave('d1', { rev, userId: 7, save, storage, online });
}

describe('autosave of a new post (no server draft yet)', () => {
  it('keeps the text under mb-admin-draft-new with its request key, then moves it to mb-admin-draft-<id> once the draft exists', async () => {
    expect(storageKey(NEW_DRAFT)).toBe('mb-admin-draft-new');
    let a!: ReturnType<typeof autosave>;
    let created = false;
    const save = vi.fn(async (p: unknown) => {
      if (!created) {
        created = true;
        a.setId('d9'); // the create answered: from now on this is draft d9
        expect(storage.getItem('mb-admin-draft-new')).toBeNull();
        expect(readStored(storage, 'd9')?.body).toBe('first words');
        return { ok: false, status: 0, error: 'network' } as CallResult; // and the save itself did not get through
      }
      return { ok: true, data: { rev: 2 } } as CallResult;
    });
    a = autosave(NEW_DRAFT, { rev: 1, userId: 7, save, storage, online, clientKey: 'key-key-key-key-1' });
    a.change(snap('first words'));
    const kept = readStored(storage, NEW_DRAFT);
    expect(kept?.body).toBe('first words');
    expect(kept?.userId).toBe(7);
    expect(kept?.clientKey).toBe('key-key-key-key-1');
    await vi.advanceTimersByTimeAsync(3100);
    expect(readStored(storage, 'd9')?.body).toBe('first words'); // still kept, under the new key
    expect(hasUnsaved(storage)).toBe(true);
    await vi.advanceTimersByTimeAsync(15_100);
    expect(save).toHaveBeenCalledTimes(2);
    expect(storage.m.size).toBe(0); // confirmed: nothing kept under either key
    expect(get(a.status)).toBe('saved');
  });
  it('setId with nothing stored moves nothing and later copies use the new key', () => {
    const a = autosave(NEW_DRAFT, { rev: 1, userId: 7, save: async () => ({ ok: true, data: { rev: 2 } }) as CallResult, storage, online });
    a.setId('d5');
    a.change(snap('x'));
    expect(storage.getItem('mb-admin-draft-new')).toBeNull();
    expect(readStored(storage, 'd5')?.body).toBe('x');
  });
});

describe('autosave', () => {
  it('uses the key mb-admin-draft-<id>', () => {
    expect(storageKey('abc')).toBe('mb-admin-draft-abc');
  });

  it('keeps the text on this computer at once and saves 3 s after the LAST change', async () => {
    const save = vi.fn(async () => ({ ok: true, data: { rev: 4 } }) as CallResult);
    const a = make(save);
    a.change(snap('one'));
    expect(readStored(storage, 'd1')?.body).toBe('one');
    expect(get(a.status)).toBe('saving');
    await vi.advanceTimersByTimeAsync(2000);
    a.change(snap('two'));
    await vi.advanceTimersByTimeAsync(2900);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ data: { title: 'Habari' }, body: 'two', slug: 'habari', rev: 3 });
    expect(get(a.status)).toBe('saved');
    expect(storage.getItem('mb-admin-draft-d1')).toBeNull(); // cleared once the server confirmed
    expect(a.rev()).toBe(4);
  });

  it('keeps the text when the call rejects (offline), retries when back online, then clears it', async () => {
    let fail = true;
    const save = vi.fn(async () => (fail ? ({ ok: false, status: 0, error: 'network' } as CallResult) : ({ ok: true, data: { rev: 4 } } as CallResult)));
    const a = make(save);
    a.change(snap('kept'));
    await vi.advanceTimersByTimeAsync(3100);
    expect(get(a.status)).toBe('offline');
    expect(readStored(storage, 'd1')).toMatchObject({ body: 'kept', rev: 3, userId: 7 });
    expect(hasUnsaved(storage)).toBe(true);
    fail = false;
    onlineCb?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(get(a.status)).toBe('saved');
    expect(readStored(storage, 'd1')).toBeNull();
  });

  it('a thrown call (the bridge refused) is kept too', async () => {
    const save = vi.fn(async () => { throw new Error('boom'); });
    const a = make(save);
    a.change(snap('kept'));
    expect(await a.flush()).toBe(false);
    expect(readStored(storage, 'd1')?.body).toBe('kept');
  });

  it('a 401 (session gone while typing) keeps the text for after the next sign-in', async () => {
    const a = make(async () => ({ ok: false, status: 401, error: 'signed_out' }));
    a.change(snap('typed before expiry'));
    expect(await a.flush()).toBe(false);
    expect(readStored(storage, 'd1')?.body).toBe('typed before expiry');
  });

  it('409 newer_version: conflict with the message; Keep mine saves with the new rev', async () => {
    const save = vi
      .fn<(p: unknown) => Promise<CallResult>>()
      .mockResolvedValueOnce({ ok: false, status: 409, error: 'newer_version', rev: 9 })
      .mockResolvedValueOnce({ ok: true, data: { rev: 10 } });
    const a = make(save);
    a.change(snap('mine'));
    await a.flush();
    expect(get(a.status)).toBe('conflict');
    expect(get(a.conflict)).toEqual({ rev: 9 });
    expect(AUTOSAVE_TEXT.conflict).toBe('A newer version was saved on another computer.');
    expect(readStored(storage, 'd1')?.body).toBe('mine');
    // no automatic save while the conflict is open
    a.change(snap('mine 2'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    await a.keepMine();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'mine 2', rev: 9 }));
    expect(get(a.status)).toBe('saved');
    expect(get(a.conflict)).toBeNull();
    expect(a.rev()).toBe(10);
  });

  it('a change made while a save is on its way is saved next and stays stored until then', async () => {
    let release: (r: CallResult) => void = () => {};
    const save = vi
      .fn<(p: unknown) => Promise<CallResult>>()
      .mockImplementationOnce(() => new Promise((r) => { release = r; }))
      .mockResolvedValueOnce({ ok: true, data: { rev: 5 } });
    const a = make(save);
    a.change(snap('first'));
    const f = a.flush();
    a.change(snap('second'));
    release({ ok: true, data: { rev: 4 } });
    await f;
    expect(readStored(storage, 'd1')).toMatchObject({ body: 'second', rev: 4 });
    await a.flush();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'second', rev: 4 }));
    expect(readStored(storage, 'd1')).toBeNull();
  });

  it('422 field errors are shown and the text kept', async () => {
    const a = make(async () => ({ ok: false, status: 422, error: 'invalid', fields: { slug: 'That slug is already used.' } }));
    a.change(snap('x'));
    await a.flush();
    expect(get(a.status)).toBe('error');
    expect(get(a.problem)).toEqual({ message: 'That slug is already used.', fields: { slug: 'That slug is already used.' } });
    expect(readStored(storage, 'd1')).not.toBeNull();
  });

  it('clearAllDrafts removes every mb-admin-draft-* key and nothing else', () => {
    storage.setItem('mb-admin-draft-a', '{}');
    storage.setItem('mb-admin-draft-b', '{}');
    storage.setItem('theme', 'dark');
    clearAllDrafts(storage);
    expect([...storage.m.keys()]).toEqual(['theme']);
    expect(hasUnsaved(storage)).toBe(false);
  });
});

describe('drafts of several websites (lib/sites.ts draftPrefix, set by stores.ts when the website changes)', () => {
  afterEach(() => setDraftPrefix(draftPrefix(null)));

  it('a copy kept for one website is not found, restored or overwritten under another', () => {
    const body = JSON.stringify({ v: 1, userId: 7, rev: 3, at: 1, data: { title: 'Habari' }, body: 'first site', slug: 'habari' });
    setDraftPrefix(draftPrefix('mayobe'));
    storage.setItem(storageKey('d1'), body);
    expect(storageKey('d1')).toBe('mb-admin-draft-d1'); // the key from before there were several websites
    expect(readStored(storage, 'd1')?.body).toBe('first site');
    setDraftPrefix(draftPrefix('wildlife'));
    expect(storageKey('d1')).toBe('mb-admin-draft@wildlife:d1');
    expect(readStored(storage, 'd1')).toBe(null); // the same draft id on the other website: nothing of the first site's
    expect(readStored(storage, NEW_DRAFT)).toBe(null);
    storage.setItem(storageKey('d1'), body.replace('first site', 'second site'));
    setDraftPrefix(draftPrefix('mayobe'));
    expect(readStored(storage, 'd1')?.body).toBe('first site');
  });

  it('a sign-out warns about, and clears, the copies of every website', () => {
    storage.setItem('mb-admin-draft@wildlife:new', '{}');
    storage.setItem('theme', 'dark');
    expect(hasUnsaved(storage)).toBe(true);
    storage.setItem('mb-admin-draft-a', '{}');
    clearAllDrafts(storage);
    expect([...storage.m.keys()]).toEqual(['theme']);
  });

  // An editor belongs to the website it was opened on, for as long as it lives. The person can change website while a save is
  // still on its way, or while text waits on this computer; whatever that editor does afterwards must stay under ITS website.
  it('an editor keeps writing and removing under the website it was opened on, whatever website is chosen later', async () => {
    setDraftPrefix(draftPrefix('mayobe'));
    let answer!: (r: CallResult) => void;
    const save = vi.fn(() => new Promise<CallResult>((res) => (answer = res)));
    const a = autosave('d1', { rev: 3, userId: 7, save, storage, online });
    // the other website has text waiting under the same draft id, and a new post that was never saved
    const theirs = JSON.stringify({ v: 1, userId: 7, rev: 1, at: 1, data: {}, body: 'second site' });
    storage.setItem('mb-admin-draft@wildlife:d1', theirs);
    storage.setItem('mb-admin-draft@wildlife:new', theirs);

    a.change(snap('first site, typed'));
    const flushed = a.flush();
    setDraftPrefix(draftPrefix('wildlife')); // the person changed website while the save was on its way
    a.change(snap('first site, typed again')); // (a late key press reaching the old editor)
    expect(JSON.parse(storage.getItem('mb-admin-draft-d1')!).body).toBe('first site, typed again');
    expect(storage.getItem('mb-admin-draft@wildlife:d1')).toBe(theirs);

    answer({ ok: true, data: { rev: 4 } });
    await flushed;
    await vi.advanceTimersByTimeAsync(3000); // the newer text is sent in its turn
    expect(save).toHaveBeenCalledTimes(2);
    answer({ ok: true, data: { rev: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    // saved: the first website's copy is gone, the other website's copies were never touched
    expect(storage.getItem('mb-admin-draft-d1')).toBe(null);
    expect(storage.getItem('mb-admin-draft@wildlife:d1')).toBe(theirs);
    expect(storage.getItem('mb-admin-draft@wildlife:new')).toBe(theirs);
    a.dispose();
  });

  it('a new post made on one website moves to its own key there, never to the other website\'s', async () => {
    setDraftPrefix(draftPrefix('wildlife'));
    const a = autosave(NEW_DRAFT, { rev: 0, userId: 7, save: async () => ({ ok: false, status: 0, error: 'network' }), storage, online, clientKey: 'k1' });
    a.change(snap('a new wildlife post'));
    setDraftPrefix(draftPrefix('mayobe'));
    a.setId('w9');
    expect([...storage.m.keys()]).toEqual(['mb-admin-draft@wildlife:w9']);
    a.discard();
    expect([...storage.m.keys()]).toEqual([]);
    a.dispose();
  });

  it('once an editor is closed it sends nothing more: no save follows the one that was on its way', async () => {
    setDraftPrefix(draftPrefix('mayobe'));
    let answer!: (r: CallResult) => void;
    const save = vi.fn(() => new Promise<CallResult>((res) => (answer = res)));
    const a = autosave('d1', { rev: 3, userId: 7, save, storage, online });
    a.change(snap('one'));
    void a.flush();
    a.change(snap('two')); // newer text while the first save is on its way
    a.dispose(); // the editor is closed (the person left, or changed website)
    answer({ ok: true, data: { rev: 4 } });
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledTimes(1);
    // the newer text was not sent, and it is still kept on this computer for the next time this post is opened
    expect(JSON.parse(storage.getItem('mb-admin-draft-d1')!).body).toBe('two');
  });

  it('an odd prefix is not taken', () => {
    setDraftPrefix('mb-admin-theme');
    expect(storageKey('x')).toBe('mb-admin-draft-x');
  });
});

describe('restorePlan: what to do with stored text when a draft opens', () => {
  const server = { rev: 3, data: { title: 'Habari' }, body: 'server text', slug: 'habari' };
  const stored = (o: object): Stored => ({ v: 1 as const, userId: 7, rev: 3, data: { title: 'Habari' }, body: 'local text', slug: 'habari', at: 1, ...o });
  it('nothing stored, another person\'s text, or the same text: use the server\'s', () => {
    expect(restorePlan(null, server, 7)).toBe('server');
    expect(restorePlan(stored({ userId: 8 }), server, 7)).toBe('server');
    expect(restorePlan(stored({ body: 'server text' }), server, 7)).toBe('same');
  });
  it('text made on the server\'s rev is restored; text made on an older rev is a conflict', () => {
    expect(restorePlan(stored({}), server, 7)).toBe('restore');
    expect(restorePlan(stored({ rev: 2 }), server, 7)).toBe('conflict');
    expect(AUTOSAVE_TEXT.restored).toBe('Restored text that was not saved yet.');
  });
});

describe('firstChange: where restored text first differs from the server copy (the editor shows that place)', () => {
  it('the first differing position, or null when equal', () => {
    expect(firstChange('abc', 'abc')).toBeNull();
    expect(firstChange('abc', 'abX')).toBe(2);
    expect(firstChange('long text', 'long text, then more')).toBe(9);
    expect(firstChange('', 'new')).toBe(0);
    expect(firstChange('cut here', 'cut')).toBe(3);
  });
});
