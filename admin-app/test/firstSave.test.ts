// The first save of a published post must never undo somebody else's change, and a lost answer must not lock the person out.
import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { adoptLiveCopy, autosave, readStored, restorePlan, storageKey, type KeyValueStore } from '../src/renderer/lib/autosave';
import { firstSave } from '../src/renderer/lib/firstSave';
import type { CallResult } from '../src/shared/ipc';

function memory(): KeyValueStore {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}
const online = { on: () => () => {} };
const LOST: CallResult = { ok: false, status: 0, error: 'timeout' };

/** A server with one published post and its drafts. */
function server(live: { body: string; oid: string }) {
  const s = { live, draft: null as null | { id: string; body: string; rev: number; baseBlob: string; authorId: number }, loseCreate: false, loseSave: false };
  const out = () => ({ ...s.draft!, slug: 'p', data: {}, liveSlug: 'p', updatedAt: 1, media: [], clientKey: null });
  return {
    s,
    make: async (): Promise<CallResult> => {
      if (s.draft) return { ok: false, status: 409, error: 'draft_exists', draftId: s.draft.id };
      s.draft = { id: 'draft_0123456789', body: s.live.body, rev: 1, baseBlob: s.live.oid, authorId: 1 };
      if (s.loseCreate) return ((s.loseCreate = false), LOST);
      return { ok: true, data: out() };
    },
    read: async (): Promise<CallResult> => ({ ok: true, data: out() }),
    save: async (_id: string, t: { body: string; rev: number }): Promise<CallResult> => {
      if (t.rev !== s.draft!.rev) return { ok: false, status: 409, error: 'newer_version', rev: s.draft!.rev };
      s.draft = { ...s.draft!, body: t.body, rev: s.draft!.rev + 1 };
      if (s.loseSave) return ((s.loseSave = false), LOST);
      return { ok: true, data: { rev: s.draft.rev } };
    },
  };
}
function open(srv: ReturnType<typeof server>, opened: string, storage = memory(), userId = 1) {
  const first = firstSave({ create: () => ({ fromLive: 'p' }), opened, userId, make: srv.make, read: srv.read, save: srv.save, made: (d) => a.setId(d.id) });
  const a = autosave('live-p', { rev: 1, userId, base: opened, save: first.save, storage, online, delay: 1e6, retryMs: 1e6 });
  return { a, storage, first };
}
const mine = { data: {}, body: 'my text' };

describe('first save of a published post', () => {
  it('nobody else touched it: the draft is made and the text saved', async () => {
    const srv = server({ body: 'one', oid: 'A' });
    const { a, storage } = open(srv, 'A');
    a.change(mine);
    expect(await a.flush()).toBe(true);
    expect(srv.s.draft).toMatchObject({ body: 'my text', rev: 2 });
    expect(storage.length).toBe(0);
  });

  it('somebody published after it was opened: asked, and their text is untouched until the person chooses', async () => {
    const srv = server({ body: 'their new text', oid: 'B' });
    const { a, storage } = open(srv, 'A');
    a.change(mine);
    expect(await a.flush()).toBe(false);
    expect(get(a.conflict)).toEqual({ rev: 1 });
    expect(srv.s.draft!.body).toBe('their new text');
    // closing the app now: the next opening asks again, it does not put the old text back by itself
    const kept = readStored(storage, 'draft_0123456789');
    expect(kept?.body).toBe('my text');
    expect(restorePlan(kept, { data: {}, body: 'their new text', rev: 1 }, 1)).toBe('conflict');
    expect(await a.keepMine()).toBe(true);
    expect(srv.s.draft!.body).toBe('my text');
  });

  it('typing on while the question is open keeps it a question', async () => {
    const srv = server({ body: 'their new text', oid: 'B' });
    const { a, storage } = open(srv, 'A');
    a.change(mine);
    await a.flush();
    a.change({ data: {}, body: 'my text, longer' });
    expect(restorePlan(readStored(storage, 'draft_0123456789'), { data: {}, body: 'their new text', rev: 1 }, 1)).toBe('conflict');
  });

  it('the answer to the create was lost: the untouched draft is taken and the text saved', async () => {
    const srv = server({ body: 'one', oid: 'A' });
    srv.s.loseCreate = true;
    const { a } = open(srv, 'A');
    a.change(mine);
    expect(await a.flush()).toBe(false);
    expect(await a.flush()).toBe(true);
    expect(srv.s.draft!.body).toBe('my text');
  });

  it('a draft that holds work, or is somebody else\'s, is asked about; Keep mine then goes through', async () => {
    for (const d of [{ rev: 3, authorId: 1 }, { rev: 1, authorId: 2 }]) {
      const srv = server({ body: 'one', oid: 'A' });
      srv.s.draft = { id: 'draft_0123456789', body: 'their work', baseBlob: 'A', ...d };
      const { a } = open(srv, 'A');
      a.change(mine);
      expect(await a.flush()).toBe(false);
      expect(get(a.conflict)).toEqual({ rev: d.rev });
      expect(srv.s.draft.body).toBe('their work');
      expect(await a.keepMine()).toBe(true);
    }
  });

  it('a draft this person may not see: a plain sentence, the text stays here', async () => {
    const srv = server({ body: 'one', oid: 'A' });
    const first = firstSave({ create: () => ({}), opened: 'A', userId: 1, make: async () => ({ ok: false, status: 409, error: 'draft_exists' }), read: srv.read, save: srv.save, made: () => {} });
    const storage = memory();
    const a = autosave('live-p', { rev: 1, userId: 1, base: 'A', save: first.save, storage, online, delay: 1e6 });
    a.change(mine);
    expect(await a.flush()).toBe(false);
    expect(get(a.problem)?.message).toMatch(/open draft of this post/);
    expect(readStored(storage, 'live-p')?.base).toBe('A');
  });

  it('a save refused as older can be kept afterwards (the new rev is used, not the first one)', async () => {
    const srv = server({ body: 'one', oid: 'A' });
    srv.s.loseSave = true;
    const { a } = open(srv, 'A');
    a.change(mine);
    expect(await a.flush()).toBe(false); // saved on the server, answer lost
    expect(await a.flush()).toBe(false); // rev 1 again: refused
    expect(get(a.conflict)).toEqual({ rev: 2 });
    expect(await a.keepMine()).toBe(true);
  });
});

describe('a copy kept under the published post, when a draft exists by now', () => {
  const put = (s: KeyValueStore, base: string) => s.setItem(storageKey('live-p'), JSON.stringify({ v: 1, userId: 1, rev: 1, data: {}, body: 'kept', at: 1, base }));
  const server1 = { data: {}, body: 'one', rev: 1 };
  it('comes back on the untouched draft of the same version', () => {
    const s = memory();
    put(s, 'A');
    adoptLiveCopy(s, 'live-p', { id: 'd1', rev: 1, baseBlob: 'A' }, 1, 'A');
    expect(restorePlan(readStored(s, 'd1'), server1, 1)).toBe('restore');
    expect(s.length).toBe(1);
  });
  it('is asked about on any other draft; never taken from another person; never over a newer copy', () => {
    const s = memory();
    put(s, 'A');
    adoptLiveCopy(s, 'live-p', { id: 'd1', rev: 1, baseBlob: 'B' }, 1, 'A');
    expect(restorePlan(readStored(s, 'd1'), server1, 1)).toBe('conflict');
    const t = memory();
    put(t, 'A');
    adoptLiveCopy(t, 'live-p', { id: 'd1', rev: 1, baseBlob: 'A' }, 2, 'A');
    expect(readStored(t, 'd1')).toBeNull();
    expect(readStored(t, 'live-p')?.body).toBe('kept');
  });
});
