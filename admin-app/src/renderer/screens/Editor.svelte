<script lang="ts">
  // The post editor: the fields, a Markdown text editor (CodeMirror) with a toolbar for the site's syntax, the live
  // preview (the site's own code and stylesheet) and the build's checks, live. Autosave keeps every change on this
  // computer at once and saves it 3 s after the last change; Save saves now. Publish (owner and admin) saves first,
  // asks in PublishDialog (errors block, warnings need a reason), then shows the build (BuildStatus) or, when the live
  // post changed after the draft started, both versions (ConflictView). Publishers see "Send for review" (Phase 2).
  // A new post (draftId null) has no server draft until its first change: then one is made and autosave takes over.
  // Layout (redesign spec 5.9, the old panel's): EditorTop, then the canvas (StatsStrip, CoverBlock, the big title,
  // the address line, Toolbar, the text) beside the 320 px SidePanel of cards (FieldsForm); the preview is a column
  // ("Side by side") or a drawer over the dimmed editor. Focus mode shows only the canvas.
  import '../live.css';
  import { onMount, onDestroy, tick } from 'svelte';
  import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
  import { EditorState, Compartment } from '@codemirror/state';
  import { BODY_MAX } from '../../shared/caps';
  import { MESSAGES } from '../lib/forms';
  import { basicSetup } from 'codemirror';
  import { markdown as mdLang, markdownLanguage } from '@codemirror/lang-markdown';
  import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
  import { tags as t } from '@lezer/highlight';
  import { siteCms, safe } from '../lib/cms';
  import { me, editorFlush, locked, paletteOpen } from '../lib/stores';
  import { matchShortcut, editorShortcutKeymap, repeatedToggle, type ShortcutId } from '../lib/shortcuts';
  import { toast } from '../ui/toast';
  import { asDraft, cleanData, slugFromTitle, withPublishDates, loadPanelOpen, savePanelOpen, type Draft, type PostRow, type Site } from '../lib/posts';
  import type { PreviewView } from '../lib/preview';
  import CountNote from '../ui/CountNote.svelte';
  import { firstSave } from '../lib/firstSave';
  import { autosave, adoptLiveCopy, readStored, restorePlan, firstChange, AUTOSAVE_TEXT, NEW_DRAFT, type Autosave, type Snapshot } from '../lib/autosave';
  import { runChecks, locate, FIELD_NAMES, type CheckField, type CheckItem } from '../lib/checks';
  import { toolEdit, toolKeymap, type ToolKind, type Command } from '../lib/toolbar';
  import { textStats, readingGrade, checksPassed } from '../lib/textstats';
  import FieldsForm from '../components/FieldsForm.svelte';
  import { frontMatterProblems } from '../lib/rules';
  import { SERVER_TEXT } from '../lib/serverErrors';
  import EditorTop from '../components/editor/EditorTop.svelte';
  import Assistant, { type Range, type SeoKey } from '../components/editor/Assistant.svelte';
  import { asAiInfo, headingAbove, tagsFrom, applyCorrection, type AiInfo } from '../lib/ai';
  import StatusBar from '../components/editor/StatusBar.svelte';
  import LiveOverlays from '../components/editor/LiveOverlays.svelte';
  import EditBlockDialog from '../components/editor/EditBlockDialog.svelte';
  import { liveExtensions, redraw, blockOf } from '../lib/live/extension';
  import { LiveController } from '../lib/live/controller';
  import { loadEditorView, saveEditorView } from '../lib/editorView';
  import CoverBlock from '../components/editor/CoverBlock.svelte';
  import Toolbar from '../components/editor/Toolbar.svelte';
  import SidePanel from '../components/editor/SidePanel.svelte';
  import QualityPanel from '../components/QualityPanel.svelte';
  import LinksHelper from '../components/editor/LinksHelper.svelte';
  import SharePack from '../components/editor/SharePack.svelte';
  import { brokenLinks, liveRows, linkPath, linkMarkdown } from '../lib/links';
  import Preview from '../components/Preview.svelte';
  import PicturePicker from '../components/PicturePicker.svelte';
  import VideoPicker from '../components/VideoPicker.svelte';
  import { insertAt, picturesInBody, removePicture, PICTURE_TEXT, toWebp, convertErrorOf, pictureName, putFreeName, pictureBlock, dataUrlOf } from '../lib/picture';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import PublishDialog from '../components/PublishDialog.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import ConflictView from '../components/ConflictView.svelte';
  import Loader from '../ui/Loader.svelte';
  import { reveal } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';
  import {
    PUBLISH_TEXT, REASON_MIN, reasonLength, asPublished, asConflict, publishProblem, clearLocalCopies, postUrl, EARLIER_TEXT, keepEarlierText, readEarlierText, dropEarlierText, type Conflict,
  } from '../lib/publish';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let {
    draftId,
    liveSlug = null,
    fresh = {},
    site,
    posts,
    onClose,
  }: { draftId: string | null; liveSlug?: string | null; fresh?: Record<string, unknown>; site: Site; posts: PostRow[]; onClose: () => void } = $props();

  let draft = $state<Draft | null>(null);
  let loadError = $state('');
  let data = $state<Record<string, unknown>>({});
  let body = $state('');
  let slug = $state('');
  let media = $state(new Map<string, string>());
  let notice = $state('');
  // the "Restored text" notice stays in sight under the top bar (the restore scrolls the text to the change) until the
  // next change to the post
  let noticePinned = $state(false);
  let saver = $state<Autosave | null>(null);
  let host: HTMLDivElement | undefined = $state();
  let view: EditorView | null = null;
  // the same view, for the parts that draw over it (reactive)
  let viewRef = $state<EditorView | null>(null);
  // Live view (the default) shows the formatted text with the Markdown marks away from the cursor; Source shows the
  // Markdown as written. The text is the same either way. One choice per person, kept on this computer.
  let liveOn = $state(loadEditorView(prefs0()));
  const modeBox = new Compartment();
  let cursorKind = $state<'p' | 'h2' | 'h3' | 'other'>('p');
  let cursorLabel = $state('Paragraph');
  let editing = $state<{ from: number; to: number; text: string } | null>(null);
  function prefs0() {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  }
  const controller = new LiveController({
    runTool: (k) => applyTool(k),
    editLine: (l) => (editing = l),
    live: () => liveOn,
    storage: prefs0(),
  });

  // what the preview and the checks show: the text 200 ms after the last change (the only pause before the preview)
  const SETTLE_MS = 200;
  let settled = $state<{ data: Record<string, unknown>; body: string; slug: string }>({ data: {}, body: '', slug: '' });
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const myName = $derived($me?.profile?.name ?? $me?.name ?? '');
  const canPickAuthor = $derived($me?.role === 'owner' || $me?.role === 'admin');
  const slugLocked = $derived(!!draft?.liveSlug);
  // the autosave's stores, mirrored here (the saver is replaced when the draft is loaded again)
  let saveStatus = $state<string>('');
  let conflict = $state<{ rev: number } | null>(null);
  let problem = $state<{ message: string; fields?: Record<string, string> } | null>(null);
  let offSaver: (() => void) | null = null;
  // true while the text is set by the app (loading a draft): those edits are not changes to save
  let quiet = false;

  // ---------- layout ----------
  // svelte-ignore state_referenced_locally
  const openedNew = draftId === null && !liveSlug; // "New post" for the whole visit; an existing draft or live post is "Edit post"
  const prefs = typeof localStorage === 'undefined' ? undefined : localStorage;
  let panelOpen = $state(loadPanelOpen(prefs)); // remembered on this computer (mb-admin-editor-panel)
  let previewOpen = $state(false);
  let previewMode = $state<'side' | 'drawer'>('side');
  let previewView = $state<PreviewView>({ width: 'desktop', dark: window.matchMedia('(prefers-color-scheme: dark)').matches, y: 0, focusPlace: false });
  let fields: FieldsForm | undefined = $state();
  let focusMode = $state(false);
  let previewButton: HTMLButtonElement | undefined = $state();
  let drawer: HTMLDialogElement | undefined = $state();

  const otherSlugs = $derived(posts.filter((p) => (!draft?.id || p.draftId !== draft.id) && p.slug !== draft?.liveSlug && p.slug).map((p) => p.slug));
  // the share pack: only for a post that is on the site (its live row and address)
  const liveRow = $derived(draft?.liveSlug ? liveRows(posts).find((r) => r.slug === draft!.liveSlug) : undefined);
  // the front matter as the server will publish it: the dates are set there, so no check looks at the draft's own
  const toPublish = $derived(withPublishDates(settled.data, draft?.liveSlug ? { date: liveRow?.date ?? null } : null));
  const checksResult = $derived(
    runChecks(toPublish, settled.body, { slug: settled.slug, categories: site.categories, assetNames: site.assetNames, media: [...media.keys()], otherSlugs }),
  );

  // links in the text to no published post (an extra group in the Checks card, outside the build's rules)
  const broken = $derived(brokenLinks(settled.body, posts));
  let linkOpen = $state(false);

  const stats = $derived(textStats(settled.body));
  const grade = $derived(readingGrade(settled.body));
  const passed = $derived(checksPassed(checksResult));
  const title = $derived(typeof data.title === 'string' ? data.title : '');

  const STATUS_LABEL: Record<string, string> = {
    saved: AUTOSAVE_TEXT.saved,
    saving: AUTOSAVE_TEXT.saving,
    offline: AUTOSAVE_TEXT.offline,
    conflict: 'Not saved',
    error: AUTOSAVE_TEXT.error,
  };

  function settle(now = false) {
    if (settleTimer) clearTimeout(settleTimer);
    const run = () => {
      settleTimer = null;
      settled = { data: cleanData($state.snapshot(data) as Record<string, unknown>), body, slug };
    };
    if (now) run();
    else settleTimer = setTimeout(run, SETTLE_MS);
  }

  function snapshot() {
    const out: { data: Record<string, unknown>; body: string; slug?: string } = { data: cleanData($state.snapshot(data) as Record<string, unknown>), body };
    if (!slugLocked) out.slug = slug;
    return out;
  }

  function changed() {
    touched = true;
    noticePinned = false;
    saver?.change(snapshot());
    settle();
  }

  // the slug follows the title while it is empty or still the title's own slug, until someone types a slug
  let slugTouched = $state(false);
  let titleFocus = $state(false);
  let slugOpen = $state(false);
  async function openSlug() {
    slugOpen = true;
    await tick();
    document.getElementById('f-slug')?.focus();
  }
  function setTitle(v: string) {
    const before = title;
    data.title = v;
    if (!slugLocked && !slugTouched && (slug === '' || slug === slugFromTitle(before))) slug = slugFromTitle(v);
    changed();
  }
  function setSlug(v: string) {
    slugTouched = true;
    slug = v.trim().toLowerCase();
    changed();
  }

  // A new post: kept on this computer under mb-admin-draft-new from the first change, like any draft. The first save
  // makes the server draft (empty, so no slug or field can refuse it; its request key makes a create that is sent
  // again, after a lost answer, return the same draft), moves the copy to mb-admin-draft-<id> and saves the text.
  // Retries are the autosave's own (when the network is back and every 15 s).
  let touched = $state(false);
  let newId = ''; // the server draft a new post got
  let newKey = ''; // its request key (its copy on this computer carries it)
  const isNew = $derived(!!draft && !draft.id);

  function requestKey(): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function attachNew(clientKey: string) {
    stopSaver();
    newId = '';
    newKey = clientKey;
    const a: Autosave = autosave(NEW_DRAFT, { rev: 1, userId: $me?.id ?? 0, clientKey, save: first(() => ({ slug: '', data: {}, body: '', clientKey }), () => a) });
    mirror(a);
  }

  // A live post opened for editing has NO server draft: opening it must not make the post "changed" (it used to, and showed
  // as a draft that kept other people out). Like a new post, the draft is made at the first save: the server copies the live
  // post (drafts.create {fromLive}), then the person's text is saved on top. Until then the copy kept on this computer is
  // under mb-admin-draft-live-<slug>; setId() moves it to the draft's own key.
  const LIVE_KEY = (slug0: string) => `live-${slug0}`;
  function attachLive(slug0: string, oid: string | null) {
    stopSaver();
    newId = '';
    const a: Autosave = autosave(LIVE_KEY(slug0), { rev: 1, userId: $me?.id ?? 0, base: oid, save: first(() => ({ fromLive: slug0 }), () => a, oid) });
    mirror(a);
  }

  /** The save of a text with no server draft yet (lib/firstSave.ts): the draft is made first, and a published post that moved on
   * since `opened` is asked about, never written over. */
  function first(create: () => Record<string, unknown>, its: () => Autosave, opened?: string | null) {
    return firstSave({
      create, opened, userId: $me?.id ?? 0,
      make: (b) => safe(() => cms.call('drafts.create', {}, b)),
      read: (id) => safe(() => cms.call('drafts.get', { draftId: id })),
      save: (id, s) => safe(() => cms.call('drafts.save', { draftId: id }, s)),
      made: (d) => {
        newId = d.id;
        its().setId(d.id);
        if (saver === its()) draft = d;
      },
    }).save;
  }

  /** The live post with no draft: its text and fields as the site has them, and no server draft made. */
  async function openLive(slug0: string): Promise<boolean> {
    const r = await safe(() => cms.call('posts.get', { slug: slug0 }));
    const v = r.ok ? (r.data as { live?: { data?: Record<string, unknown>; body?: string; oid?: string } | null; draft?: unknown } | null) : null;
    const own = v?.draft ? asDraft(v.draft) : null;
    if (own) {
      // a real draft of this post exists (saved by someone, or by this person earlier): it is what opens
      draft = own;
      await tick();
      if (!view) makeView('');
      start(own);
      void loadMedia(own);
      return true;
    }
    const live = v?.live;
    if (!live || typeof live.body !== 'string' || !live.data) return false;
    const uid = $me?.id ?? 0;
    const server = { data: live.data, body: live.body, slug: slug0, rev: 1 };
    draft = { id: '', slug: slug0, data: live.data, body: live.body, rev: 0, baseBlob: live.oid ?? null, liveSlug: slug0, authorId: uid, updatedAt: 0, media: [], clientKey: null };
    const stored = readStored(globalThis.localStorage ?? null, LIVE_KEY(slug0));
    const plan = restorePlan(stored, server, uid);
    const from = plan === 'restore' || plan === 'conflict' ? stored! : server;
    data = { ...from.data };
    slug = slug0;
    await tick();
    if (!view) makeView('');
    setText(from.body);
    attachLive(slug0, live.oid ?? null);
    notice = '';
    noticePinned = false;
    // kept text that was written on another version of the post: somebody published since, so the person is asked
    const older = !!stored && (stored.base ?? null) !== (live.oid ?? null);
    // 'server': nothing is kept on this computer for this post, so the live text is what opens and nothing is changed
    if (plan === 'same' || plan === 'server') saver!.discard();
    else if (older) {
      touched = true;
      saver!.startConflict(1, snapshot());
    } else {
      // text kept on this computer from an earlier visit that never reached the server: it comes back, as for any draft
      notice = AUTOSAVE_TEXT.restored;
      noticePinned = true;
      touched = true;
      saver!.change(snapshot());
    }
    settle(true);
    return true;
  }

  /** Save what is waiting now (Save, leaving, signing out, unlocking). True when nothing is left unsaved. */
  async function flushAll(): Promise<boolean> {
    return saver ? saver.flush() : true;
  }

  // ---------- pictures ----------
  let pictureOpen = $state(false);
  let videoOpen = $state(false);
  let pictureError = $state('');
  const fieldPicture = (v: unknown) => /^\/?assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)$/.exec(typeof v === 'string' ? v : '')?.[1];
  // every name a new picture may not take: the site's pictures, this draft's files, names in the text and the fields
  const taken = $derived(new Set<string>([
    ...site.assetNames,
    ...media.keys(),
    ...picturesInBody(body),
    ...['image', 'heroImage', 'emailImage'].map((k) => fieldPicture(data[k])).filter((x): x is string => !!x),
  ]));
  // this draft's own pictures shown in the text (they can be removed here)
  const inlinePictures = $derived(picturesInBody(body).filter((n) => media.has(n)));

  // ---------- the assistant (components/editor/Assistant.svelte) ----------
  // The server says whether the AI tools are open to this person on this website (GET ai); until it has, and when it says
  // no, there is no entry. The panel never changes the article by itself: each function below runs on a button of the panel.
  let aiInfo = $state<AiInfo | null>(null);
  let assistantOpen = $state(false);
  let assistantButton: HTMLButtonElement | undefined = $state();
  async function loadAi() {
    const r = await safe(() => cms.call('ai.get'));
    const got = r.ok ? asAiInfo(r.data) : null;
    aiInfo = got?.allowed ? got : null;
  }
  async function closeAssistant() {
    assistantOpen = false;
    await tick();
    assistantButton?.focus();
  }
  const aiRead = () => ({
    title: typeof data.title === 'string' ? data.title : '',
    body: view ? view.state.doc.toString() : body,
    selected: '',
    category: typeof data.category === 'string' ? data.category : '',
    label: typeof data.label === 'string' ? data.label : '',
  });
  function aiSelection(): Range {
    if (!view) return { from: body.length, to: body.length, text: '' };
    const m = view.state.selection.main;
    return { from: m.from, to: m.to, text: view.state.sliceDoc(m.from, m.to) };
  }
  const aiHeading = () => (view ? headingAbove(view.state.doc.toString(), view.state.selection.main.head, 'markdown') : '');
  /** One change of the assistant, as one step of the text's own Undo. */
  function aiChange(from: number, to: number, insert: string) {
    if (!view) return;
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: 'input.assistant' });
  }
  function aiInsert(text: string, how: 'cursor' | 'range' | 'all', range?: Range): boolean {
    if (!view) return false;
    const doc = view.state.doc.toString();
    if (how === 'all') {
      aiChange(0, doc.length, text.trim() + '\n');
      return true;
    }
    if (how === 'range' && range && doc.slice(range.from, range.to) === range.text) {
      aiChange(range.from, range.to, text.trim());
      return true;
    }
    const e = insertAt(doc, view.state.selection.main.head, text.trim());
    aiChange(e.from, e.to, e.insert);
    return how === 'cursor';
  }
  function aiCorrection(original: string, suggestion: string): boolean {
    if (!view) return false;
    const c = applyCorrection(view.state.doc.toString(), original, suggestion);
    if (!c) return false;
    aiChange(c.from, c.to, suggestion);
    return true;
  }
  function aiSeo(key: SeoKey, value: string | string[]) {
    if (key === 'keywords') data.tags = tagsFrom(Array.isArray(value) ? value : [], site.tags, Array.isArray(data.tags) ? (data.tags as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    else data[key === 'seoTitle' ? 'metaTitle' : key] = String(value).replace(/\s+/g, ' ').trim();
    changed();
  }
  /** A picture the assistant made: converted and uploaded as any other picture of the post (lib/picture.ts), then used. */
  async function aiPicture(picture: Blob, alt: string, credit: string, as: 'cover' | 'inline'): Promise<string> {
    let out;
    try {
      out = await toWebp(picture, { kind: as === 'cover' ? 'cover' : 'inline' });
    } catch (e) {
      return convertErrorOf(e);
    }
    const kind = as === 'cover' ? 'cover' : 'inline';
    // a cover that is this draft's own file is replaced under its name, as the cover's own form does (PicturePicker): a new
    // file for every try would fill the draft's ten pictures with covers nobody can see or remove
    const now = as === 'cover' ? fieldPicture(data.image) : undefined;
    const own = now && media.has(now) ? now : null;
    if (!pictureName(kind, slug, taken, own)) return PICTURE_TEXT.slugFirst;
    const id = await ensureDraft();
    if (!id) return PICTURE_TEXT.noDraft;
    const bytes = new Uint8Array(await out.blob.arrayBuffer());
    const sent = await putFreeName(kind, slug, taken, own, (name) => safe(() => cms.call('media.put', { draftId: id, name }, bytes)));
    if (!sent.ok) return sent.error;
    onMedia(sent.name, await dataUrlOf(out.blob));
    if (as === 'cover') {
      data.image = `assets/posts/${sent.name}`;
      data.imageAlt = alt;
      data.imageCredit = credit;
      changed();
    } else if (view) {
      const e = insertAt(view.state.doc.toString(), view.state.selection.main.head, pictureBlock(alt, sent.name, credit));
      aiChange(e.from, e.to, e.insert);
    }
    return '';
  }

  /** The server draft's id; a new post is saved first (that makes its draft). */
  async function ensureDraft(): Promise<string | null> {
    if (draft?.id) return draft.id;
    if (!saver) return null;
    touched = true;
    saver.change(snapshot());
    await saver.flush();
    return draft?.id || newId || null;
  }

  function onMedia(name: string, url: string | null) {
    const m = new Map(media);
    if (url) m.set(name, url);
    else m.delete(name);
    media = m;
  }

  function insertPicture(markdown: string) {
    if (!view) return;
    const at = view.state.selection.main.head;
    const e = insertAt(view.state.doc.toString(), at, markdown);
    const end = e.from + e.insert.length;
    view.dispatch({ changes: e, selection: { anchor: end }, scrollIntoView: true });
    pictureOpen = false;
    videoOpen = false;
    view.focus();
  }

  async function removeInline(name: string) {
    pictureError = '';
    let r;
    try {
      const id = await ensureDraft();
      r = id ? await safe(() => cms.call('media.delete', { draftId: id, name })) : null;
    } catch {
      r = null;
    }
    if (!r || (!r.ok && r.status !== 404)) {
      pictureError = PICTURE_TEXT.removeFailed;
      return;
    }
    onMedia(name, null);
    const next = removePicture(view ? view.state.doc.toString() : body, name);
    if (view) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
    else {
      body = next;
      changed();
    }
  }

  function setText(text: string) {
    body = text;
    if (view && view.state.doc.toString() !== text) {
      quiet = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      } finally {
        quiet = false;
      }
    }
  }

  /** CodeMirror's own commands (undo, redo, the search panel) run through its keymap, as the shortcut would. */
  function runKey(key: string, shift = false): boolean {
    if (!view) return false;
    const mac = /Mac/.test(navigator.platform);
    const ev = new KeyboardEvent('keydown', { key, shiftKey: shift, ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true });
    view.focus();
    return runScopeHandlers(view, ev, 'editor');
  }

  async function applyCommand(id: Command['id']) {
    if (id === 'undo') runKey('z');
    else if (id === 'redo') runKey('y');
    else if (id === 'find') runKey('f');
    else {
      focusMode = !focusMode;
      await tick();
      view?.focus();
    }
  }

  function applyTool(kind: ToolKind): boolean {
    if (!view) return false;
    if (kind === 'picture') {
      // a picture from this computer: the picker (made to the site's rules, uploaded, then put at the cursor)
      pictureOpen = !pictureOpen;
      if (pictureOpen) void tick().then(() => document.getElementById('inline-picture')?.querySelector('button')?.focus());
      return true;
    }
    if (kind === 'video') {
      // a video from this computer: converted by ffmpeg in main, uploaded with its poster, then its ::video line goes at the cursor
      videoOpen = !videoOpen;
      if (videoOpen) void tick().then(() => document.getElementById('inline-video')?.querySelector('button')?.focus());
      return true;
    }
    const sel = view.state.selection.main;
    const e = toolEdit(kind, view.state.doc.toString(), sel.from, sel.to);
    view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.anchor, head: e.head }, scrollIntoView: true });
    view.focus();
    return true;
  }

  // Markdown colours from the app's tokens (light and dark alike); headings bold, never underlined
  const mdStyle = HighlightStyle.define([
    { tag: t.heading, fontWeight: '700', color: 'var(--text)' },
    { tag: [t.processingInstruction, t.meta], color: 'var(--text-3)' },
    { tag: t.strong, fontWeight: '700' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.strikethrough, textDecoration: 'line-through' },
    { tag: [t.link, t.url], color: 'var(--link)' },
    { tag: t.monospace, color: 'var(--text-2)' },
    { tag: t.quote, color: 'var(--text-2)', fontStyle: 'italic' },
  ]);

  function makeView(text: string) {
    if (!host) return;
    // handled in the text and stopped there (Ctrl+K is the link in the text; lib/toolbar.ts toolKeymap)
    const toolKeys = toolKeymap(applyTool);
    // the app's editor shortcuts inside the text too (lib/shortcuts.ts): Ctrl+S, Ctrl+Enter, Ctrl+Shift+P, Ctrl+\, F11,
    // and Ctrl+Shift+K for the palette (Ctrl+K here is the link); they take over CodeMirror's own Ctrl+Enter and
    // Ctrl+Shift+K
    const appKeys = editorShortcutKeymap((id) => (runShortcut(id), true));
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: text,
        extensions: [
          keymap.of(toolKeys),
          keymap.of(appKeys),
          // Esc in the text leaves focus mode (CodeMirror would keep the key for itself)
          keymap.of([{ key: 'Escape', run: () => (focusMode ? ((focusMode = false), true) : false) }]),
          basicSetup,
          // the text may not grow past 1 MB (main checks it again): a longer paste is refused and the notice says so
          EditorState.changeFilter.of((tr) => {
            // a change that shortens the text is always allowed, so a draft that is already over the cap can still be cut down
            if (!tr.docChanged || tr.newDoc.length <= BODY_MAX || tr.newDoc.length < tr.startState.doc.length) return true;
            notice = MESSAGES.bodyTooLong;
            return false;
          }),
          mdLang({ base: markdownLanguage }),
          syntaxHighlighting(mdStyle),
          modeBox.of(modeExtensions(liveOn)),
          controller.extension(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-labelledby': 'body-label', 'aria-describedby': 'body-hint', 'aria-multiline': 'true', role: 'textbox', spellcheck: 'true' }),
          EditorView.updateListener.of((u) => {
            controller.update(u);
            if (u.selectionSet || u.docChanged) trackCursor(u.state);
            if (!u.docChanged || quiet) return;
            body = u.state.doc.toString();
            changed();
          }),
        ],
      }),
    });
    viewRef = view;
    controller.attach(view);
    trackCursor(view.state);
  }

  const KIND_LABEL: Record<string, string> = {
    paragraph: 'Paragraph', h2: 'Heading 2', h3: 'Heading 3', heading: 'Heading', ul: 'Bulleted list', ol: 'Numbered list', quote: 'Quote', code: 'Monospace block',
    table: 'Table', media: 'Video or picture', carousel: 'Carousel', html: 'HTML', rule: 'Divider', figure: 'Picture',
  };
  function trackCursor(state: EditorState) {
    const b = blockOf(state, state.selection.main.head);
    const k = b?.kind ?? 'paragraph';
    cursorKind = k === 'paragraph' ? 'p' : k === 'h2' ? 'h2' : k === 'h3' ? 'h3' : 'other';
    cursorLabel = KIND_LABEL[k] ?? 'Paragraph';
  }

  /** What differs between the two views: the live decorations and the proportional page look, or neither. */
  function modeExtensions(live: boolean) {
    return live
      ? [liveExtensions({ media: () => media, edit: (l) => (editing = l) }), EditorView.editorAttributes.of({ class: 'cm-mode-live' })]
      : [EditorView.editorAttributes.of({ class: 'cm-mode-source' })];
  }

  function toggleView() {
    liveOn = !liveOn;
    saveEditorView(prefs0(), liveOn);
    view?.dispatch({ effects: modeBox.reconfigure(modeExtensions(liveOn)) });
    controller.schedule();
    view?.focus();
  }

  // a picture added or removed: the figures in the text draw again
  $effect(() => {
    void media;
    if (view && liveOn) view.dispatch({ effects: redraw.of(null) });
  });

  function saveEditedLine(line: string) {
    const e = editing;
    editing = null;
    if (!view || !e) return;
    // only that line, and only if it is still the line that was opened
    if (view.state.sliceDoc(e.from, e.to) !== e.text) {
      toast('The line changed while the dialog was open. Open it again.', 'info');
      return;
    }
    view.dispatch({ changes: { from: e.from, to: e.to, insert: line }, userEvent: 'input.block', scrollIntoView: true });
    view.focus();
  }

  function bytesToDataUrl(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:image/webp;base64,${btoa(s)}`;
  }

  async function loadMedia(d: Draft) {
    const m = new Map<string, string>();
    for (const x of d.media) {
      const r = await safe(() => cms.call('media.get', { draftId: d.id, name: x.name }));
      if (r.ok && r.data instanceof Uint8Array) m.set(x.name, bytesToDataUrl(r.data));
    }
    media = m;
  }

  function stopSaver() {
    offSaver?.();
    offSaver = null;
    saver?.dispose();
    saver = null;
  }

  /** The autosave for this server draft, mirrored into the screen's state. */
  function attach(d: Draft) {
    stopSaver();
    mirror(autosave(d.id, { rev: d.rev, userId: $me?.id ?? 0, save: (s) => safe(() => cms.call('drafts.save', { draftId: d.id }, s)) }));
  }

  function mirror(a: Autosave) {
    const offs = [a.status.subscribe((v) => (saveStatus = v)), a.conflict.subscribe((v) => (conflict = v)), a.problem.subscribe((v) => (problem = v))];
    offSaver = () => offs.forEach((f) => f());
    saver = a;
  }

  function start(d: Draft) {
    stopSaver();
    draft = d;
    const uid = $me?.id ?? 0;
    const store = globalThis.localStorage ?? null;
    if (d.liveSlug) adoptLiveCopy(store, LIVE_KEY(d.liveSlug), d, uid, readStored(store, LIVE_KEY(d.liveSlug))?.base ?? null);
    const stored = readStored(store, d.id);
    const server = { data: d.data, body: d.body, slug: d.slug, rev: d.rev };
    const plan = restorePlan(stored, server, uid);
    const from = plan === 'restore' || plan === 'conflict' ? stored! : server;
    data = { ...from.data };
    slug = from.slug ?? d.slug;
    setText(from.body);
    attach(d);
    const a = saver!;
    notice = '';
    noticePinned = false;
    if (plan === 'same') a.discard();
    else if (plan === 'restore') {
      notice = AUTOSAVE_TEXT.restored;
      noticePinned = true;
      touched = true; // changes not on the server yet: a live post's button says Update
      a.change(snapshot());
      // show the restored text: the cursor where it first differs from the server copy, brought into view
      const at = firstChange(d.body, from.body);
      if (view && at !== null) view.dispatch({ selection: { anchor: Math.min(at, view.state.doc.length) }, effects: EditorView.scrollIntoView(Math.min(at, view.state.doc.length), { y: 'center' }) });
    } else if (plan === 'conflict') {
      touched = true;
      a.startConflict(d.rev, snapshot());
    }
    settle(true);
  }

  async function load() {
    loadError = '';
    const id = draft?.id || draftId;
    if (!id && liveSlug) {
      if (!(await openLive(liveSlug))) loadError = 'The post could not be opened. Try again.';
      return;
    }
    if (!id) {
      // a new post: no server draft yet. This person's own copy of a new post left unsaved comes back; another
      // person's copy is not shown (and is replaced at the first change, as for any draft).
      const uid = $me?.id ?? 0;
      const stored = readStored(globalThis.localStorage ?? null, NEW_DRAFT);
      const mine = stored && stored.userId === uid ? stored : null;
      draft = { id: '', slug: '', data: {}, body: '', rev: 0, baseBlob: null, liveSlug: null, authorId: uid, updatedAt: 0, media: [], clientKey: null };
      data = mine ? { ...mine.data } : { ...fresh };
      slug = mine?.slug ?? '';
      await tick();
      if (!view) makeView('');
      setText(mine?.body ?? '');
      attachNew(mine?.clientKey && /^[A-Za-z0-9_-]{16,64}$/.test(mine.clientKey) ? mine.clientKey : requestKey());
      if (mine) {
        notice = AUTOSAVE_TEXT.restored;
        noticePinned = true;
        touched = true;
        saver!.change(snapshot());
      }
      settle(true);
      return;
    }
    const r = await safe(() => cms.call('drafts.get', { draftId: id }));
    const d = r.ok ? asDraft(r.data) : null;
    if (!d) {
      loadError = 'The draft could not be opened. Try again.';
      return;
    }
    if (!view) {
      draft = d;
      await tick();
      makeView('');
    }
    start(d);
    void loadMedia(d);
  }

  // ---------- publish ----------
  const canPublish = $derived($me?.role === 'owner' || $me?.role === 'admin');
  let publishOpen = $state(false);
  let publishBusy = $state(false);
  let publishMsg = $state('');
  let serverErrors = $state<CheckItem[]>([]);
  let serverWarnings = $state<CheckItem[]>([]);
  let reason = $state('');
  // the live version's blob the person chose to publish over (Use my version, or Start again from the live version)
  let ackBase: string | null = null;
  let ackNew = false; // the person chose "Publish as a new post" (the post this draft came from is gone)
  let published = $state<{ commit: string; url: string | null; title: string; slug: string } | null>(null);
  let conflictData = $state<Conflict | null>(null);

  // "Opening the draft": the logo loader keeps its minimum time like every waiting area. The text editor is made as
  // soon as the draft arrives (it needs its element), so while the loader is still held the editor is there but not
  // seen (.held), and when the loader goes it rises in (only after a loader was really shown).
  const draftWait = waitFlag();
  const draftShown = draftWait.shown;
  $effect.pre(() => draftWait.set(!draft && !loadError && !published));
  let bodyEl: HTMLDivElement | undefined = $state();
  // the page is at least as tall as the window, so the status bar rests on the window's bottom edge even for an empty or a short post
  // (position: sticky only holds it there once the text is longer than the window)
  let canvasEl: HTMLDivElement | undefined = $state();
  let canvasMin = $state(0);
  function fitCanvas() {
    if (!canvasEl) return;
    const top = canvasEl.getBoundingClientRect().top + window.scrollY;
    canvasMin = Math.max(0, Math.round(window.innerHeight - top));
  }
  $effect(() => {
    if (!canvasEl) return;
    fitCanvas();
    const root = canvasEl.closest('.editor');
    const ro = new ResizeObserver(() => fitCanvas());
    if (root) ro.observe(root);
    window.addEventListener('resize', fitCanvas);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fitCanvas);
    };
  });
  let wasHeld = false;
  $effect(() => {
    const held = $draftShown;
    if (wasHeld && !held && bodyEl) {
      const r = reveal(bodyEl, { max: 3 });
      wasHeld = held;
      return () => r.destroy();
    }
    wasHeld = held;
  });

  const asItems = (list: string[]): CheckItem[] => list.map((m) => ({ m, ...locate(m, settled.body) }));
  const merge = (a: CheckItem[], b: CheckItem[]) => [...a, ...b.filter((x) => !a.some((y) => y.m === x.m))];
  // what the server would refuse in the front matter (featured by a publisher, hidden characters, aliases,
  // pictures a new post may not use): said here, on the field and in the publish dialog, before anything is sent
  const ruleProblems = $derived(frontMatterProblems(toPublish, { role: $me?.role, live: !!draft?.liveSlug }));
  const ruleItems = $derived(Object.entries(ruleProblems).map(([k, m]) => ({ m: `${FIELD_NAMES[k as CheckField] ?? k}: ${m}`, field: k as CheckField })));
  const dialogErrors = $derived(merge(merge(asItems(checksResult.errors), ruleItems), serverErrors));
  const dialogWarnings = $derived(merge(asItems(checksResult.warnings), serverWarnings));
  const publishDisabled = $derived(!saver || saveStatus === 'conflict' || (isNew && !touched) || !!conflictData || publishBusy);
  // a post on the site: Update after a change in this visit, Re-publish (the same text again) before one
  const publishLabel = $derived(!draft?.liveSlug ? PUBLISH_TEXT.publish : touched ? PUBLISH_TEXT.update : PUBLISH_TEXT.republish);

  function openPublish() {
    if (!canPublish || publishDisabled) return;
    settle(true);
    serverErrors = [];
    serverWarnings = [];
    publishMsg = '';
    publishOpen = true;
  }

  /** The server's refusal as dialog items: field errors point at their field, the rest are placed like the checks. */
  function refusalItems(list: string[], fields: Record<string, string> | undefined): CheckItem[] {
    const out: CheckItem[] = [];
    for (const [k, m] of Object.entries(fields ?? {})) out.push({ m, field: (k in FIELD_NAMES ? k : 'body') as CheckField });
    for (const m of list) if (!out.some((x) => x.m === m)) out.push({ m, ...locate(m, settled.body) });
    return out;
  }

  async function doPublish() {
    if (publishBusy || !saver) return;
    publishBusy = true;
    publishMsg = 'Saving the text...';
    let saved = false;
    try {
      saved = await saver.flush(); // whatever is waiting (or still on its way) is saved before the publish reads it
    } catch {
      saved = false;
    }
    const id = draft?.id || newId;
    if (!saved || !id) {
      publishBusy = false;
      publishMsg = PUBLISH_TEXT.saveFirst;
      return;
    }
    settle(true);
    if (dialogErrors.length) {
      publishBusy = false;
      publishMsg = PUBLISH_TEXT.fixErrors;
      return;
    }
    if (dialogWarnings.length && reasonLength(reason) < REASON_MIN) {
      publishBusy = false;
      publishMsg = PUBLISH_TEXT.reasonShort;
      return;
    }
    publishMsg = PUBLISH_TEXT.saving;
    // the revision this editor last loaded or saved: the server refuses (409 draft_changed) when the draft moved on since
    const req: { rev: number; reason?: string; baseBlob?: string; asNew?: true } = { rev: saver.rev() };
    if (reason.trim()) req.reason = reason.trim();
    if (ackBase) req.baseBlob = ackBase;
    if (ackNew) req.asNew = true;
    const r = await safe(() => cms.call('drafts.publish', { draftId: id }, req));
    publishBusy = false;
    const done = r.ok ? asPublished(r.data) : null;
    if (done) {
      const d = settled.data;
      const cat = typeof d.category === 'string' ? d.category : null;
      const label = typeof d.label === 'string' ? d.label : null;
      clearLocalCopies(globalThis.localStorage ?? null, id, draft?.clientKey ?? (newKey || null));
      stopSaver();
      publishOpen = false;
      publishMsg = '';
      published = {
        commit: done.commit,
        url: done.url ?? postUrl(cat, label, slug),
        title: typeof d.title === 'string' ? d.title : '',
        slug,
      };
      await tick();
      document.getElementById('bs-title')?.focus();
      return;
    }
    if (!r.ok && r.error === 'draft_changed') {
      // the draft was saved elsewhere after this editor read it: nothing was published. The text stays; Reload keeps a copy of it.
      publishOpen = false;
      publishMsg = '';
      changedAfterOpen = true;
      saver.startConflict(typeof r.rev === 'number' ? r.rev : saver.rev(), snapshot());
      return;
    }
    const c = r.ok ? null : asConflict(r);
    if (c) {
      conflictData = c;
      publishOpen = false;
      publishMsg = '';
      return;
    }
    if (r.ok) {
      publishMsg = 'The post could not be published. Try again.';
      return;
    }
    const p = publishProblem(r);
    serverErrors = refusalItems(p.errors, r.error === 'invalid' ? r.fields : undefined);
    serverWarnings = refusalItems(p.warnings, undefined);
    publishMsg = p.message;
  }

  async function useMine() {
    const live = conflictData?.live;
    if (!live) return;
    ackBase = live.oid;
    await republish();
  }

  // the post this draft came from is gone and the person confirmed: publish it as a new post at the same slug
  async function asNew() {
    if (!conflictData || conflictData.live) return;
    ackNew = true;
    await republish();
  }

  async function republish() {
    conflictData = null;
    serverErrors = [];
    serverWarnings = [];
    publishMsg = '';
    settle(true);
    publishOpen = true;
    await tick();
    // the reason given before still holds; without one (and with warnings) the dialog asks for it first
    if (!dialogErrors.length && (!dialogWarnings.length || reasonLength(reason) >= REASON_MIN)) void doPublish();
  }

  async function startAgain() {
    const live = conflictData?.live;
    if (!live) return;
    ackBase = live.oid;
    conflictData = null;
    data = { ...live.data };
    setText(live.body);
    changed();
    notice = PUBLISH_TEXT.replaced;
    await tick();
    document.querySelector<HTMLElement>('.editor h1')?.focus();
  }

  async function conflictBack() {
    conflictData = null;
    await tick();
    document.querySelector<HTMLElement>('.editor h1')?.focus();
  }

  async function save() {
    if (!saver || (isNew && !touched)) return;
    if (!saver.pending()) saver.change(snapshot());
    await saver.flush();
  }

  // 409 draft_changed from a publish: the conflict banner says so, and Reload keeps the person's text on this computer
  let changedAfterOpen = $state(false);
  let earlierKept = $state(false);
  async function reload() {
    const id = draft?.id;
    let kept = false;
    if (changedAfterOpen && id) kept = keepEarlierText(globalThis.localStorage ?? null, id, $me?.id ?? 0, saver?.rev() ?? 0, snapshot());
    changedAfterOpen = false;
    saver?.discard();
    notice = '';
    await load();
    earlierKept = kept;
    if (kept) {
      notice = EARLIER_TEXT.kept;
      noticePinned = true;
    }
  }

  function putBack() {
    const id = draft?.id;
    const mine = id ? readEarlierText(globalThis.localStorage ?? null, id, $me?.id ?? 0) : null;
    if (!mine || !id) return;
    data = { ...mine.data };
    if (typeof mine.slug === 'string' && !slugLocked) slug = mine.slug;
    setText(mine.body);
    touched = true;
    changed();
    dropEarlierText(globalThis.localStorage ?? null, id);
    earlierKept = false;
    notice = '';
    noticePinned = false;
  }

  async function keepMine() {
    changedAfterOpen = false;
    await saver?.keepMine();
  }

  // Leaving with text the server has not taken: ask (the copy stays on this computer), never drop it silently
  let askLeave = $state(false);
  async function back() {
    if (await flushAll()) onClose();
    else askLeave = true;
  }

  // ---------- panel, preview, focus mode ----------
  function setPanel(open: boolean) {
    panelOpen = open;
    savePanelOpen(prefs, open);
  }

  async function showPanel() {
    if (panelOpen && !focusMode) return;
    focusMode = false;
    setPanel(true);
    await tick();
  }

  async function togglePanel() {
    if (focusMode) {
      focusMode = false;
      setPanel(true);
      return;
    }
    // hiding the panel that holds the focus: the focus goes to the Show panel button, never to the page
    const inside = !!document.activeElement?.closest('#side-panel');
    setPanel(!panelOpen);
    if (!panelOpen && inside) {
      await tick();
      document.querySelector<HTMLButtonElement>('button[aria-controls="side-panel"]')?.focus({ preventScroll: true });
    }
  }

  // a picture dropped (or pasted) onto the cover: the cover picker in the panel takes its bytes (lib/drop.ts)
  async function dropCover(file: File | null) {
    await showPanel();
    await openCover();
    await fields?.takeCover(file);
  }

  async function openChecks() {
    await showPanel();
    const h = document.getElementById('q-title');
    h?.scrollIntoView({ block: 'nearest' });
    h?.focus({ preventScroll: true });
  }

  async function openCover() {
    await showPanel();
    const group = document.getElementById('f-image')?.closest('fieldset');
    group?.scrollIntoView({ block: 'nearest' });
    group?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }

  function togglePreview() {
    if (previewOpen) closePreview();
    else {
      focusMode = false;
      previewOpen = true;
    }
  }

  async function closePreview() {
    const back = previewMode === 'drawer';
    previewOpen = false;
    await tick();
    if (back) previewButton?.focus({ preventScroll: true });
  }

  // the drawer is a modal: shown with showModal (the editor behind is inert), Escape closes it
  $effect(() => {
    if (drawer && !drawer.open) drawer.showModal();
  });

  function drawerClick(e: MouseEvent) {
    if (e.target === drawer) void closePreview(); // a press on the dimmed editor beside it
  }

  /** One of the editor's shortcuts (lib/shortcuts.ts SHORTCUTS), from the window or from inside the text. */
  function runShortcut(id: ShortcutId) {
    if (id === 'palette') paletteOpen.set(true);
    else if (id === 'save') void save();
    else if (id === 'publish') {
      if (canPublish) openPublish();
      else toast(PUBLISH_TEXT.reviewNote, 'info'); // Send for review is not built yet (Phase 2): say who publishes instead of nothing
    } else if (id === 'preview') togglePreview();
    else if (id === 'panel') void togglePanel();
    else if (id === 'focus') void toggleFocus();
    else if (id === 'link') openLinks();
    else if (id === 'source') toggleView();
    else if (id === 'slash') controller.openSlash();
    else if (id === 'blockmenu') controller.openBlockMenu();
    else if (id === 'bubble') controller.focusBubble();
    else if (id === 'moveup') controller.move(-1);
    else if (id === 'movedown') controller.move(1);
  }

  // ---------- link to a post ----------
  function openLinks() {
    if (!view || linkOpen) return;
    // a link's text is one line: a selection over several lines is refused (nothing changes), the simplest honest rule
    const sel = view.state.selection.main;
    if (view.state.doc.lineAt(sel.from).number !== view.state.doc.lineAt(sel.to).number) {
      toast('Select words on one line to make them a link.', 'info');
      view.focus();
      return;
    }
    linkOpen = true;
  }

  /** The picked post's link at the cursor, or around the selected words (they become the link's text). */
  function insertLink(row: PostRow) {
    linkOpen = false;
    if (!view) return;
    const sel = view.state.selection.main;
    const chosen = view.state.sliceDoc(sel.from, sel.to);
    const md = linkMarkdown(chosen.trim() ? chosen : row.title || row.slug, linkPath(row));
    // its own undo step: a userEvent that CodeMirror's history never joins with the typing before it
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: md }, selection: { anchor: sel.from + md.length }, scrollIntoView: true, userEvent: 'input.link' });
    view.focus();
  }

  function cancelLinks() {
    linkOpen = false;
    view?.focus();
  }

  async function toggleFocus() {
    const inText = !!view?.hasFocus;
    focusMode = !focusMode;
    await tick();
    if (inText) view?.focus();
  }

  /** A held toggle (Ctrl+Shift+P, Ctrl+Backslash, F11) repeating: swallowed before the text or anything else sees
   * it, so only the first press switches (no flicker). Capture phase on the window: it runs ahead of CodeMirror. */
  function dropRepeats(e: KeyboardEvent) {
    if (repeatedToggle(e, 'editor')) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  const IN_TEXT = new Set<ShortcutId>(['slash', 'blockmenu', 'bubble', 'moveup', 'movedown']);
  function globalKeys(e: KeyboardEvent) {
    if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
    const id = matchShortcut(e, 'editor');
    // the app-wide ones (palette, list) are the shell's; the editor's own are run here
    // the block keys belong to the text itself (they are in its keymap, from lib/shortcuts.ts)
    if (id && id !== 'palette' && id !== 'help' && !IN_TEXT.has(id)) {
      e.preventDefault();
      runShortcut(id);
    } else if (e.key === 'Escape' && focusMode) {
      e.preventDefault();
      focusMode = false;
    }
  }

  async function pick(field: CheckField, line?: number) {
    if (field === 'body') {
      if (!view) return;
      if (line && line <= view.state.doc.lines) {
        const l = view.state.doc.line(line);
        view.dispatch({ selection: { anchor: l.from, head: l.to }, scrollIntoView: true });
      }
      view.focus();
      return;
    }
    if (field !== 'title' && field !== 'slug') await showPanel();
    if (field === 'slug') {
      slugOpen = true;
      await tick();
    }
    const el = document.getElementById(`f-${field}`);
    const details = el?.closest('details');
    if (details && !details.open) {
      details.open = true;
      await tick();
    }
    el?.scrollIntoView({ block: 'nearest' });
    el?.focus({ preventScroll: true });
  }

  onMount(() => {
    void load();
    void loadAi();
    editorFlush.set(flushAll);
    // a save refused while the app was locked is sent once it is unlocked
    const offLock = locked.subscribe((v) => {
      if (!v && saver?.pending()) void saver.flush();
    });
    return offLock;
  });

  onDestroy(() => {
    editorFlush.set(null);
    if (settleTimer) clearTimeout(settleTimer);
    stopSaver();
    controller.destroy();
    view?.destroy();
  });
</script>

<svelte:window onkeydown={globalKeys} onkeydowncapture={dropRepeats} />

{#if publishOpen}
  <PublishDialog title={typeof settled.data.title === 'string' ? settled.data.title : ''} errors={dialogErrors} warnings={dialogWarnings}
    message={publishMsg} busy={publishBusy} bind:reason onPublish={doPublish} onCancel={() => { publishOpen = false; publishMsg = ''; }} onPick={pick} />
{/if}
{#if askLeave}
  <ConfirmDialog title="Leave?" text={AUTOSAVE_TEXT.leave} confirmLabel="Leave" onConfirm={() => { askLeave = false; onClose(); }} onCancel={() => (askLeave = false)} />
{/if}

<div class="editor" class:focus={focusMode} class:ai-open={assistantOpen && !!aiInfo && !published}>
  <EditorTop heading={openedNew ? 'New post' : 'Edit post'} words={stats.words} minutes={stats.minutes} showActions={!published}
    {panelOpen} onTogglePanel={togglePanel} {previewOpen} onPreview={togglePreview} bind:previewButton
    saveDisabled={!saver || saveStatus === 'conflict' || (isNew && !touched)} saveTitle={isNew && !touched ? 'Nothing to save yet.' : undefined} onSave={save}
    {canPublish} {publishLabel} {publishDisabled} publishTitle={isNew && !touched ? PUBLISH_TEXT.nothing : undefined} onPublish={openPublish}
    reviewLabel={PUBLISH_TEXT.review} reviewNote={PUBLISH_TEXT.reviewNote} onBack={back}
    assistant={!!aiInfo && !!draft} {assistantOpen} onAssistant={() => (assistantOpen ? void closeAssistant() : (assistantOpen = true))} bind:assistantButton />
  {#if aiInfo && draft && !published}
    <Assistant open={assistantOpen} info={aiInfo} read={aiRead} selection={aiSelection} heading={aiHeading} credit
      seoLabels={{ seoTitle: 'Search title', metaDescription: 'Search description', keywords: 'Tags', excerpt: 'Excerpt' }}
      onClose={closeAssistant} onInsert={aiInsert} onTitle={setTitle} onSeo={aiSeo} onCorrection={aiCorrection} onPicture={aiPicture} />
  {/if}

  {#if loadError}
    <p class="form-error" role="alert">{loadError}</p>
    <button type="button" class="btn btn-secondary" onclick={load}>Try again</button>
  {/if}
  {#if notice}<p class="notice" class:pinned={noticePinned} role="status">{notice}{#if earlierKept} <button type="button" class="link-btn" onclick={putBack}>{EARLIER_TEXT.putBack}</button>{/if}</p>{/if}
  {#if conflict}
    <div class="banner" role="alert">
      <p>{changedAfterOpen ? SERVER_TEXT.draftChanged : AUTOSAVE_TEXT.conflict}</p>
      <div class="row">
        <button type="button" class="btn btn-secondary btn-sm" onclick={reload}>Reload</button>
        <button type="button" class="btn btn-primary btn-sm" onclick={keepMine}>Keep mine</button>
      </div>
    </div>
  {/if}
  {#if problem}<p class="form-error" role="alert">{problem.message}</p>{/if}

  <!-- an error ends the loader at once: it is not kept its minimum time beside the error's own words -->
  {#if !loadError && ((!draft && !published) || $draftShown)}
    <Loader label="Opening the draft" shown={$draftShown} />
  {/if}
  {#if published}
    <BuildStatus commit={published.commit} title={published.title} slug={published.slug} url={published.url} />
  {:else if draft}
    {#if conflictData}
      <ConflictView conflict={conflictData} title={typeof data.title === 'string' ? data.title : ''} busy={publishBusy} onUseMine={useMine} onAsNew={asNew} onStartAgain={startAgain} onBack={conflictBack} />
    {/if}
    <!-- kept in the page under the conflict view: the text editor must not be destroyed while it is hidden -->
    <div class="body" bind:this={bodyEl} class:held={$draftShown} hidden={!!conflictData} class:with-panel={panelOpen && !focusMode} class:with-preview={previewOpen && previewMode === 'side' && !focusMode}>
      <div class="canvas" bind:this={canvasEl} style:min-height="{canvasMin}px">
        <div class="paper head">
          <CoverBlock {data} {media} onOpen={openCover} onDrop={dropCover} />
          <div class="title-field">
            <label class="visually-hidden" for="f-title">Title</label>
            <textarea id="f-title" class="title-input" rows="1" placeholder="Post title" value={title} oninput={(e) => setTitle(e.currentTarget.value.replace(/\n/g, ' '))}
              onfocus={() => (titleFocus = true)} onblur={() => (titleFocus = false)}
              onkeydown={(e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) e.preventDefault(); }}
              aria-describedby="f-title-count"></textarea>
            <!-- always in the page for assistive technology; drawn only while the title is being typed or is near the limit -->
            <p class="count" class:visually-hidden={!(titleFocus || title.length >= 56)} class:over={title.length > 70} id="f-title-count" title="Clear and specific, under 70 characters">{title.length}/70 characters</p>
            <CountNote label="Title" n={title.length} range={{ max: 70 }} />
          </div>
          <div class="address">
            {#if !slugOpen && !problem?.fields?.slug}
              <p class="addr-line">
                <span class="addr-k">Address:</span> <span class="addr-v">/post/{#if typeof data.category === 'string' && data.category}{data.category}/{/if}…/{slug || 'from-the-title'}/</span>
                {#if slugLocked}<span class="addr-k">Fixed after publishing</span>{:else}<button type="button" class="link-btn" onclick={openSlug}>Edit</button>{/if}
              </p>
            {/if}
            <div class="slug-field" hidden={!slugOpen && !problem?.fields?.slug}>
              <label for="f-slug">Slug</label>
              {#if slugLocked}
                <input id="f-slug" type="text" value={slug} disabled aria-describedby="f-slug-hint" />
                <p class="hint" id="f-slug-hint">The address cannot change after the post is published.</p>
              {:else}
                <input id="f-slug" type="text" value={slug} oninput={(e) => setSlug(e.currentTarget.value)} spellcheck="false" autocomplete="off"
                  aria-describedby="f-slug-hint{problem?.fields?.slug ? ' f-slug-err' : ''}" aria-invalid={problem?.fields?.slug ? 'true' : undefined} />
                <p class="hint" id="f-slug-hint">Lowercase words and hyphens. It becomes the address.</p>
              {/if}
              {#if problem?.fields?.slug}<p class="field-error" id="f-slug-err">{problem.fields.slug}</p>{/if}
            </div>
          </div>
        </div>
        <div class="tools">
          <Toolbar onTool={applyTool} onCommand={applyCommand} onLinkPost={openLinks} onToggleView={toggleView} {pictureOpen} {videoOpen} live={liveOn} styleKind={cursorKind} />
        </div>
        <div class="paper text">
          <div id="inline-video" hidden={!videoOpen}>
            {#if videoOpen}
              <VideoPicker {slug} {taken} {body} {ensureDraft} {onMedia} onInsert={insertPicture} />
            {/if}
          </div>
          <div id="inline-picture" hidden={!pictureOpen}>
            {#if pictureOpen}
              <PicturePicker kind="inline" bind:data {slug} {taken} {media} ownName={(typeof data.author === 'string' && data.author) || myName}
                {ensureDraft} {onMedia} onChange={changed} onInsert={insertPicture} />
            {/if}
          </div>
          {#if inlinePictures.length}
            <div class="inline-list">
              <span class="label" id="inline-list-label">Pictures uploaded for the text</span>
              <ul aria-labelledby="inline-list-label">
                {#each inlinePictures as n (n)}
                  <li><img src={media.get(n)} alt="" /><code>{n}</code>
                    <button type="button" class="btn btn-secondary btn-sm" aria-label="Remove picture {n}" onclick={() => removeInline(n)}>Remove</button></li>
                {/each}
              </ul>
              {#if pictureError}<p class="field-error" role="alert">{pictureError}</p>{/if}
            </div>
          {/if}
          <span class="visually-hidden" id="body-label">Text</span>
          <div class="cm" id="body-editor" bind:this={host}></div>
        </div>
        <StatusBar {stats} {grade} passed={passed.passed} total={passed.total} blockLabel={liveOn ? cursorLabel : 'Source'} {focusMode} onFocus={toggleFocus} onChecks={openChecks}
          saveText={isNew && !touched ? '' : (STATUS_LABEL[saveStatus] ?? '')} saveWarn={saveStatus === 'offline' || saveStatus === 'conflict' || saveStatus === 'error'} />
      </div>

      {#if previewOpen && previewMode === 'side' && !focusMode}
        <div class="pv-col flat">
          <Preview data={settled.data} body={settled.body} {media} bind:mode={previewMode} bind:view={previewView} onClose={closePreview} />
        </div>
      {/if}

      <SidePanel open={panelOpen && !focusMode}>
        <FieldsForm bind:this={fields} bind:data {slug} {site} {canPickAuthor} canFeature={canPickAuthor} fieldErrors={{ ...(problem?.fields ?? {}), ...ruleProblems }} {myName} live={!!draft.liveSlug} publishedOn={String(toPublish.date)} updatedOn={String(settled.data.updated ?? '')} onChange={changed} {taken} {media} {ensureDraft} {onMedia}
          share={liveRow ? sharePack : undefined}>
          {#snippet checks()}
            <QualityPanel errors={checksResult.errors} warnings={checksResult.warnings} body={settled.body} onPick={pick} links={broken} />
          {/snippet}
        </FieldsForm>
      </SidePanel>
    </div>

    {#if viewRef}
      <LiveOverlays {controller} view={viewRef} onTool={applyTool} />
    {/if}
    {#if editing}
      <EditBlockDialog text={editing.text} onSave={saveEditedLine} onCancel={() => { editing = null; view?.focus(); }} />
    {/if}

    {#if linkOpen}
      <LinksHelper draft={{ slug: draft.liveSlug ?? slug, category: typeof data.category === 'string' ? data.category : null, label: typeof data.label === 'string' && data.label ? data.label : null, title }}
        rows={posts} onPick={insertLink} onCancel={cancelLinks} />
    {/if}

    {#if previewOpen && previewMode === 'drawer' && !conflictData}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <dialog class="pv-drawer" bind:this={drawer} aria-labelledby="pv-title" onclose={() => { if (previewOpen && previewMode === 'drawer') void closePreview(); }} onclick={drawerClick}>
        <div class="pv-sheet">
          <Preview data={settled.data} body={settled.body} {media} bind:mode={previewMode} bind:view={previewView} onClose={closePreview} />
        </div>
      </dialog>
    {/if}
  {/if}
</div>


{#snippet sharePack()}
  {#if liveRow?.url}
    <!-- the editor's words (the post being written) with the live address; the Posts row dialog uses the live post's -->
    <SharePack idPrefix="sp-panel" note="Uses the title and excerpt in the editor. The live page shows the published ones until you publish."
      post={{ title: title || liveRow.title, excerpt: typeof data.excerpt === 'string' ? data.excerpt : '', url: liveRow.url, slug: liveRow.slug }} />
  {/if}
{/snippet}

<style>
  .editor { container: editor / inline-size; max-width: 110rem; }
  /* the assistant is a sheet at the right edge: the editor moves over, so the text and the top bar's actions stay in sight */
  .editor.ai-open:not(.focus) { padding-right: calc(var(--assistant-w) - 1rem); }
  .notice { margin: 0 0 1rem; padding: 0.5rem 0.75rem; font-weight: 500; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  /* opaque while it floats over the text: the tint over the strong surface */
  .notice.pinned {
    position: sticky; top: calc(var(--topbar-h) + 0.5rem); z-index: 30;
    box-shadow: var(--t-shadow-lg);
  }
  .editor.focus .notice.pinned { top: 0; }
  .banner {
    display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; margin: 0 0 1rem; padding: 0.75rem 1rem;
    background: var(--t-surface-strong); border: 1px solid var(--t-danger); border-radius: var(--radius-sm);
  }
  .banner p { margin: 0; font-weight: 500; color: var(--t-text); }
  .banner .row { display: flex; gap: 0.5rem; }

  /* the canvas beside the panel; the side-by-side preview between them on wide windows, under them on narrower ones */
  .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; align-items: start; }
  .body[hidden] { display: none; }
  /* the editor is ready but the loader above it keeps its minimum time: not seen, not reachable, nothing moves */
  .body.held { visibility: hidden; }
  @container editor (min-width: 56rem) {
    .body.with-panel { grid-template-columns: minmax(0, 1fr) 20rem; }
    .body.with-preview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
    .body.with-panel.with-preview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
    .body.with-panel.with-preview :global(.side-panel) { grid-column: 1 / -1; grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr)); }
  }
  @container editor (min-width: 84rem) {
    .body.with-panel.with-preview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 20rem; }
    .body.with-panel.with-preview :global(.side-panel) { grid-column: auto; grid-template-columns: none; }
  }

  /* the page is a document: no box round the text; the toolbar sticks under the top bar, the status bar to the window's bottom edge */
  .editor { --gutter: 4.5rem; }
  .canvas { min-width: 0; display: flex; flex-direction: column; }
  .canvas > .paper.text { flex: 1 1 auto; }
  .paper { width: 100%; max-width: 56rem; margin-inline: auto; padding: 0 1rem 0 var(--gutter); }
  .paper.head { display: grid; gap: 0.25rem; padding-top: 0.75rem; }
  .paper.text { padding: 0.5rem 0 1.5rem; }
  .canvas > .tools { position: sticky; top: var(--topbar-h); z-index: 20; }
  .title-field { display: grid; gap: 0.125rem; }
  .title-input {
    width: 100%; padding: 0.125rem 0; font: inherit; font-size: 2rem; font-weight: 500; line-height: 1.25; color: var(--t-text);
    background: transparent; border: 0; border-bottom: 1px solid transparent; border-radius: 0; resize: none; field-sizing: content; overflow: hidden;
  }
  .title-input::placeholder { color: var(--t-text-muted); }
  .title-input:focus { outline: none; border-bottom-color: var(--t-focus); }
  .title-input { min-height: 0; }
  .title-field .count { margin: 0; }
  .address { display: grid; gap: 0.25rem; padding-bottom: 0.75rem; }
  .addr-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.5rem; margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .addr-v { min-width: 0; overflow-wrap: anywhere; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
  .addr-line .link-btn { min-height: 1.5rem; padding: 0 0.25rem; font-size: 0.8125rem; }
  .slug-field { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 0.25rem 0.5rem; }
  .slug-field[hidden] { display: none; }
  .slug-field label { font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .slug-field input { min-height: 2rem; padding: 0.25rem 0.5rem; font-size: 0.875rem; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
  .slug-field .hint, .slug-field .field-error { grid-column: 2; margin: 0; }
  .inline-list { display: grid; gap: 0.25rem; }
  .inline-list ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; }
  .inline-list li { display: flex; align-items: center; gap: 0.5rem; font-size: 0.875rem; color: var(--t-text); }
  .inline-list img { width: 3.5rem; height: 2.25rem; object-fit: cover; border-radius: 4px; border: 1px solid var(--t-hairline); }
  .inline-list code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }

  /* the text: the site's body size, a generous line */
  .cm { min-height: 28rem; }
  .cm :global(.cm-editor) { min-height: 28rem; color: var(--t-text); background: transparent; font-size: 1.0625rem; }
  /* focus is a 2 px bar at the left edge of the text column, not a box round the page */
  .cm :global(.cm-editor.cm-mode-source.cm-focused) { outline: none; box-shadow: inset 3px 0 0 var(--t-focus); }
  .cm :global(.cm-editor.cm-mode-live.cm-focused) { outline: none; }
  .cm :global(.cm-mode-source .cm-scroller) { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; line-height: 1.75; }
  .cm :global(.cm-content) { caret-color: var(--t-text); padding: 0.5rem 0; }
  .cm :global(.cm-mode-source .cm-content) { max-width: 46rem; }
  .cm :global(.cm-gutters) { background: transparent; color: var(--t-text-muted); border-right: 1px solid var(--t-hairline); }
  .cm :global(.cm-mode-live .cm-gutters) { display: none; }
  .cm :global(.cm-activeLine), .cm :global(.cm-activeLineGutter) { background: var(--t-hover); }
  .cm :global(.cm-selectionBackground), .cm :global(.cm-focused .cm-selectionBackground) { background: color-mix(in srgb, var(--t-focus) 30%, transparent) !important; }
  .cm :global(.cm-cursor) { border-left-color: var(--t-text); }
  .cm :global(.cm-panels) { color: var(--t-text); background: var(--t-surface-strong); border-color: var(--t-hairline); }
  .cm :global(.cm-panels input), .cm :global(.cm-panels button) { font: inherit; font-size: 0.875rem; }

  .pv-col { min-width: 0; position: sticky; top: 1rem; height: calc(100vh - 8rem); min-height: 30rem; padding: 1rem; border-radius: var(--radius-lg); }

  /* the drawer: the right half over the dimmed, blurred editor */
  .pv-drawer {
    position: fixed; inset: 0 0 0 auto; width: min(52rem, 100vw - 3rem); height: 100vh; max-width: none; max-height: none; margin: 0;
    padding: 0; border: 0; background: transparent; color: var(--t-text);
  }
  .pv-drawer::backdrop { background: var(--t-scrim); }
  .pv-sheet { height: 100%; padding: 1rem 1.25rem; background: var(--t-surface-strong); border-left: 1px solid var(--t-border); box-shadow: var(--t-shadow-lg); }
  @media (prefers-reduced-motion: no-preference) {
    .pv-drawer[open] .pv-sheet { animation: drawer-in 0.3s ease-out; }
  }
  @keyframes drawer-in {
    from { opacity: 0; transform: translateX(32px); }
    to { opacity: 1; transform: none; }
  }

  /* focus mode: only the canvas, over the whole window */
  .editor.focus { position: fixed; inset: 0; z-index: 60; max-width: none; padding: 1.25rem 1.5rem; overflow: auto; background: var(--t-page); }
  .editor.focus .body { max-width: 56rem; margin: 0 auto; }
  @media (prefers-reduced-motion: no-preference) {
    .editor.focus .canvas { animation: focus-in 0.3s ease-out; }
  }
  @keyframes focus-in {
    from { opacity: 0; transform: translateY(10px); }
    to { opacity: 1; transform: none; }
  }
  @container editor (max-width: 40rem) {
    .editor { --gutter: 1rem; }
    .title-input { font-size: 1.5rem; }
  }
</style>
