// Screens whose text lives only in the window (Pages, the website settings): nothing of it is kept on this computer, so leaving
// asks first, by whatever way the person leaves: the menu, another website, Sign out, Restart to update (Shell, lib/updates.ts).
// The post editors do not use this: they save by themselves (stores.ts editorFlush).
import { get, writable } from 'svelte/store';

const holder = writable<(() => boolean) | null>(null);

export const UNSAVED_TEXT = Object.freeze({
  title: 'Leave this page?',
  text: 'Your changes on this page have not been saved. They will be lost.',
  leave: 'Leave',
});

/** The screen's own "is something unsaved" for as long as it is open; the answer takes it away again (onDestroy). */
export function guardUnsaved(dirty: () => boolean): () => void {
  holder.set(dirty);
  return () => holder.update((v) => (v === dirty ? null : v));
}
export const hasUnsavedPage = (): boolean => get(holder)?.() === true;
