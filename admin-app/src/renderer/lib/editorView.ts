// The Live / Source choice of the post editor, kept per person on this computer (localStorage mb-admin-editor-view).
// Live is the default; only an explicit "source" is remembered as Source.
export const EDITOR_VIEW_KEY = 'mb-admin-editor-view';

export function loadEditorView(store: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
    return store?.getItem(EDITOR_VIEW_KEY) !== 'source';
  } catch {
    return true;
  }
}

export function saveEditorView(store: Pick<Storage, 'setItem'> | undefined, live: boolean): void {
  try {
    store?.setItem(EDITOR_VIEW_KEY, live ? 'live' : 'source');
  } catch {
    /* a full or blocked store: the choice is only for this visit */
  }
}
