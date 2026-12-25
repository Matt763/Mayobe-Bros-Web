// The first save of a text that has no server draft yet (a new post, or a published post opened for editing), for both
// editors. The draft is made first, then the person's text is saved on it. Three things may be true by then, and none of them
// may cost anybody's work (review of 2026-12-25):
//  - the published post changed after this person opened it: the new draft holds the newer text, so putting the old one over it
//    would undo the other person's change without a word;
//  - the answer to an earlier try was lost: the draft is there already, untouched, and is taken as it is;
//  - somebody (or this person on another computer) has a draft of the post: it may hold work.
// The first and the last answer 409 newer_version, so the editor asks: Reload or Keep mine (lib/autosave.ts).
import type { CallResult } from '../../shared/ipc';
import type { Snapshot } from './autosave';
import { asDraft, type Draft } from './posts';

export interface FirstSaveOptions {
  /** The body of drafts.create. */
  create: () => Record<string, unknown>;
  /** A published post: the version (blob id) the person's text was written on. Leave out for a new post. */
  opened?: string | null;
  userId: number;
  make: (body: Record<string, unknown>) => Promise<CallResult>;
  read: (draftId: string) => Promise<CallResult>;
  save: (draftId: string, s: Snapshot & { rev: number }) => Promise<CallResult>;
  /** The server draft is known now. */
  made: (d: Draft) => void;
}

const BAD: CallResult = { ok: false, status: 0, error: 'bad_arguments' };
const newer = (rev: number): CallResult => ({ ok: false, status: 409, error: 'newer_version', rev });

export function firstSave(o: FirstSaveOptions): { save: (s: Snapshot & { rev: number }) => Promise<CallResult>; id: () => string } {
  let id = '';
  // the draft's rev as the server made it, used until the server has answered a save (the autosave counts from 1 until then)
  let base: number | null = null;

  const take = (d: Draft, clash: boolean): CallResult | null => {
    id = d.id;
    base = clash ? null : d.rev;
    o.made(d);
    return clash ? newer(d.rev) : null;
  };

  async function begin(): Promise<CallResult | null> {
    const published = o.opened !== undefined;
    const r = await o.make(o.create());
    if (r.ok) {
      const d = asDraft(r.data);
      return d ? take(d, published && (d.baseBlob ?? null) !== (o.opened ?? null)) : BAD;
    }
    if (!published || r.error !== 'draft_exists' || typeof r.draftId !== 'string') return r;
    const got = await o.read(r.draftId);
    if (!got.ok) return got;
    const d = asDraft(got.data);
    if (!d) return BAD;
    const lostAnswer = d.authorId === o.userId && d.rev === 1 && (d.baseBlob ?? null) === (o.opened ?? null);
    return take(d, !lostAnswer);
  }

  return {
    id: () => id,
    async save(s) {
      if (!id) {
        const stop = await begin();
        if (stop) return stop;
      }
      const r = await o.save(id, { ...s, rev: base ?? s.rev });
      if (r.ok || (r.status === 409 && r.error === 'newer_version')) base = null;
      return r;
    },
  };
}
