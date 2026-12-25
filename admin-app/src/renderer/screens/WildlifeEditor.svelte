<script lang="ts">
  // The editor of a post on a "wildlife" website (lib/wildlife.ts; the server side is cms-worker/src/wildlife.js). A post there is
  // an HTML text and a set of facts: category and label, Red List status, scientific name, the cover's address and credit, the
  // words for search, colours and questions. The same life as the first website's editor (Editor.svelte): the text is kept on this
  // computer from the first change and saved to the server 3 s later (lib/autosave.ts); a new post or a published one gets its
  // server draft only at the first save; owner and admin publish (one commit, then BuildStatus), and a live post that changed
  // since the draft was made is compared first (ConflictView).
  // The text is written as HTML with a row of blocks to insert; the preview shows it through previewHtml, which lets through
  // only what the site's posts are made of, names pictures and never follows a link, so it loads nothing from the internet.
  import { onMount, onDestroy, tick } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { me, editorFlush, locked } from '../lib/stores';
  import { currentSite } from '../lib/sites';
  import { asDraft, type Draft, type Site } from '../lib/posts';
  import { firstSave } from '../lib/firstSave';
  import { autosave, adoptLiveCopy, readStored, restorePlan, storageKey, AUTOSAVE_TEXT, NEW_DRAFT, type Autosave, type Snapshot, type SaveStatus } from '../lib/autosave';
  import { PUBLISH_TEXT, asPublished, asConflict, publishProblem, clearLocalCopies, getLiveOrigin, type Conflict } from '../lib/publish';
  import { SERVER_TEXT } from '../lib/serverErrors';
  import {
    IUCN_NAMES, asRedList, redListLine, redListFailure, FIELD_LABEL, SNIPPETS, SLUG_RE, text, listOf, faqOf, splitList, cleanFacts, slugFromTitle, bodyStats, articlePath, labelNameOf,
    missingForPublish, previewHtml, coverShown, insertSnippet, liveKey, olderLiveKeys, type Missing, type WildField, type Snippet, type Faq,
  } from '../lib/wildlife';
  import { inlineScore, seoMetrics } from '../lib/seoScore';
  import EditorTop from '../components/editor/EditorTop.svelte';
  import Assistant, { type Range, type SeoKey } from '../components/editor/Assistant.svelte';
  import { asAiInfo, headingAbove, applyCorrection, wildFigure, AI_WORDS, type AiInfo } from '../lib/ai';
  import { toWebp, convertErrorOf } from '../lib/picture';
  import { LIBRARY_SIDE, LIBRARY_MIN_WIDTH, LIBRARY_MAX, asLibrary, freeName, nameFromFile, uploadFailure } from '../lib/wildMedia';
  import SidePanel from '../components/editor/SidePanel.svelte';
  import SeoScore from '../components/editor/SeoScore.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import ConflictView from '../components/ConflictView.svelte';
  import WildPublishDialog from '../components/WildPublishDialog.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import Loader from '../ui/Loader.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { IconName } from '../ui/icons';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let {
    draftId,
    liveSlug = null,
    site,
    onClose,
  }: { draftId: string | null; liveSlug?: string | null; site: Site; onClose: () => void } = $props();

  let draft = $state<Draft | null>(null);
  let loadError = $state('');
  let data = $state<Record<string, unknown>>({});
  let body = $state('');
  let slug = $state('');
  let notice = $state('');
  let saver = $state<Autosave | null>(null);
  let saveStatus = $state<SaveStatus>('saved');
  let conflict = $state<{ rev: number } | null>(null);
  let problem = $state<{ message: string; fields?: Record<string, string> } | null>(null);
  let offSaver: (() => void) | null = null;
  let bodyEl: HTMLTextAreaElement | undefined = $state();

  const store = () => globalThis.localStorage ?? null;
  const uid = () => $me?.id ?? 0;
  // svelte-ignore state_referenced_locally
  const openedNew = draftId === null && !liveSlug; // "New post" for the whole visit
  const canPublish = $derived($me?.role === 'owner' || $me?.role === 'admin');
  const siteName = $derived($currentSite?.name ?? 'the website');
  const title = $derived(text(data, 'title'));
  const slugLocked = $derived(!!draft?.liveSlug);
  const isNew = $derived(!!draft && !draft.id);
  const stats = $derived(bodyStats(body));
  const path = $derived(articlePath(site, data, slug));
  const labels = $derived(site.categories.find((c) => c.slug === text(data, 'category'))?.labels ?? []);
  const iucn = $derived(site.iucn?.length ? site.iucn : Object.keys(IUCN_NAMES));

  const STATUS_LABEL: Record<string, string> = {
    saved: AUTOSAVE_TEXT.saved, saving: AUTOSAVE_TEXT.saving, offline: AUTOSAVE_TEXT.offline, conflict: 'Not saved', error: AUTOSAVE_TEXT.error,
  };

  // ---------- panel and preview (each choice kept on this computer) ----------
  const PANEL_KEY = 'mb-admin-wild-panel';
  let panelOpen = $state(store()?.getItem(PANEL_KEY) !== '0');
  let previewOpen = $state(false);
  let previewButton: HTMLButtonElement | undefined = $state();
  // the text 200 ms after the last change: what the preview shows and what the SEO card counts. settle() is called
  // at every change (changed) and when a text is shown (show), preview open or not, so it is always the text as it is.
  let settledBody = $state('');
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  const shown = $derived(previewOpen ? previewHtml(settledBody, $currentSite?.origin ?? null) : '');
  // the cover, when it is kept where covers are kept (anything else is not loaded: the address is checked on the server)
  const coverUrl = $derived(coverShown(text(data, 'cover')));
  let coverBroken = $state('');
  // the SEO score as the old Wildlife CMS counted it (lib/seoScore.ts): the short one beside the word count, and the ring
  // of seven metrics, which reads the whole text and so follows the settled copy, never each key
  const seoInline = $derived(inlineScore({ title, description: text(data, 'description'), slug, cover: text(data, 'cover'), words: stats.words }));
  const seo = $derived(seoMetrics({
    title, metaTitle: text(data, 'metaTitle'), description: text(data, 'description'), keywords: text(data, 'keywords'), cover: text(data, 'cover'), body: settledBody,
  }));

  function settle(now = false) {
    if (settleTimer) clearTimeout(settleTimer);
    if (now) settledBody = body;
    else settleTimer = setTimeout(() => (settledBody = body), 200);
  }

  function togglePanel() {
    panelOpen = !panelOpen;
    try {
      store()?.setItem(PANEL_KEY, panelOpen ? '1' : '0');
    } catch { /* the choice is only not remembered */ }
  }

  async function togglePreview() {
    previewOpen = !previewOpen;
    settle(true);
    if (!previewOpen) {
      await tick();
      bodyEl?.focus({ preventScroll: true });
    }
  }

  // ---------- changes ----------
  let touched = $state(false);
  let slugTouched = $state(false);
  let slugOpen = $state(false);
  let serverMissing = $state<Missing[]>([]);

  const snapshot = (): Snapshot => ({ data: cleanFacts(data), body, slug });

  function changed() {
    touched = true;
    notice = '';
    serverMissing = [];
    saver?.change(snapshot());
    settle();
  }

  function set(key: string, value: unknown) {
    data = { ...data, [key]: value };
    changed();
  }

  // The Red List check: asks the server what the IUCN Red List says about the scientific name and takes the answer as the
  // status (through set(), so it is saved like a choice made by hand). It never stands in the way of typing.
  let redList = $state<{ busy: boolean; line: string; bad: boolean }>({ busy: false, line: '', bad: false });
  async function checkRedList() {
    const name = text(data, 'scientific').replace(/\s+/g, ' ').trim();
    if (!name || redList.busy) return;
    redList = { busy: true, line: '', bad: false };
    const r = await safe(() => cms.call('iucn.verify', {}, { scientific: name }));
    const got = r.ok ? asRedList(r.data) : null;
    if (!got) {
      redList = { busy: false, line: r.ok ? 'The answer of the Red List could not be read.' : redListFailure(r), bad: true };
      return;
    }
    if (text(data, 'iucn') !== got.status) set('iucn', got.status);
    redList = { busy: false, line: redListLine(got), bad: false };
  }

  function setTitle(v: string) {
    data = { ...data, title: v };
    // the slug follows the title until someone types a slug (never after the post is published)
    if (!slugLocked && !slugTouched) slug = slugFromTitle(v);
    changed();
  }

  function setSlug(v: string) {
    slugTouched = true;
    slug = v.trim().toLowerCase();
    changed();
  }

  // a list typed with commas: the words as typed stay in the box (a comma just typed is not taken away), the list follows
  let tagsText = $state('');
  let paletteText = $state('');
  function setList(key: 'tags' | 'palette', v: string) {
    if (key === 'tags') tagsText = v;
    else paletteText = v;
    set(key, splitList(v));
  }

  function setCategory(v: string) {
    // a label stays only when the new category has it too
    data = { ...data, category: v, label: labelNameOf(site, v, text(data, 'label')) };
    changed();
  }

  function setBody(v: string) {
    body = v;
    changed();
  }

  /** A block from the row above the text, put at the cursor (the selected words go inside it). Typed in, so Undo takes it back. */
  function insert(s: Snippet) {
    const ta = bodyEl;
    if (!ta) return;
    const from = ta.selectionStart ?? body.length;
    const to = ta.selectionEnd ?? from;
    const next = insertSnippet(body, from, to, s.html);
    const block = next.body.slice(from, next.body.length - (body.length - to));
    ta.focus();
    ta.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, block)) ta.value = next.body;
    ta.setSelectionRange(next.cursor, next.cursor);
    setBody(ta.value);
  }

  // ---------- the assistant (components/editor/Assistant.svelte) ----------
  // The server says whether the AI tools are open to this person on this website (GET ai); when it says no there is no entry.
  // The panel never changes the article by itself: each function below runs on a button of the panel.
  let aiInfo = $state<AiInfo | null>(null);
  let assistantOpen = $state(false);
  let assistantButton: HTMLButtonElement | undefined = $state();
  // the selection of the text, remembered when the text loses the focus (a click in the panel takes it)
  let lastSel = { from: 0, to: 0 };
  function keepSel() {
    if (bodyEl) lastSel = { from: bodyEl.selectionStart ?? body.length, to: bodyEl.selectionEnd ?? body.length };
  }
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
  const aiRead = () => ({ title, body, selected: '', category: text(data, 'category') });
  function aiSelection(): Range {
    const from = Math.min(lastSel.from, body.length);
    const to = Math.min(Math.max(lastSel.to, from), body.length);
    return { from, to, text: body.slice(from, to) };
  }
  const aiHeading = () => headingAbove(body, aiSelection().to, 'html');
  /** One change of the assistant, typed into the text so its own Undo takes it back. */
  function aiChange(from: number, to: number, insert: string) {
    const ta = bodyEl;
    if (!ta) return;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, insert)) ta.setRangeText(insert, from, to, 'end');
    const end = from + insert.length;
    ta.setSelectionRange(end, end);
    lastSel = { from: end, to: end };
    setBody(ta.value);
  }
  /** A block of its own line at the cursor. */
  function aiBlock(html: string) {
    const at = aiSelection().to;
    aiChange(at, at, `${at === 0 || body[at - 1] === '\n' ? '' : '\n'}${html.trim()}\n`);
  }
  function aiInsert(answer: string, how: 'cursor' | 'range' | 'all', range?: Range): boolean {
    const t = answer.trim();
    if (how === 'all') {
      aiChange(0, body.length, t + '\n');
      return true;
    }
    if (how === 'range' && range && body.slice(range.from, range.to) === range.text) {
      aiChange(range.from, range.to, t);
      return true;
    }
    aiBlock(t);
    return how === 'cursor';
  }
  function aiCorrection(original: string, suggestion: string): boolean {
    const c = applyCorrection(body, original, suggestion);
    if (!c) return false;
    aiChange(c.from, c.to, suggestion);
    return true;
  }
  function aiSeo(key: SeoKey, value: string | string[]) {
    const one = (v: string) => v.replace(/\s+/g, ' ').trim();
    if (key === 'keywords') set('keywords', (Array.isArray(value) ? value : []).map(one).filter(Boolean).join(', '));
    else set(key === 'seoTitle' ? 'metaTitle' : key === 'metaDescription' ? 'description' : 'excerpt', one(String(value)));
  }
  // a picture of this website lives in its picture library, which the CEO and the admins keep (the server refuses anyone else)
  const canAddPictures = $derived(!!$currentSite?.features.includes('media'));
  /** A picture the assistant made: converted to the library's rules, added to the website's pictures, then used. */
  async function aiPicture(picture: Blob, alt: string, _credit: string, as: 'cover' | 'inline'): Promise<string> {
    let out;
    try {
      out = await toWebp(picture, { maxSide: LIBRARY_SIDE, maxBytes: LIBRARY_MAX, minWidth: LIBRARY_MIN_WIDTH });
    } catch (e) {
      return convertErrorOf(e);
    }
    const listed = await safe(() => cms.call('library.list'));
    const lib = listed.ok ? asLibrary(listed.data) : null;
    if (!lib) return listed.ok || listed.status !== 403 ? 'The picture could not be added. Try again.' : AI_WORDS.wildNoPictures;
    const name = freeName(nameFromFile(`${slug || slugFromTitle(title) || 'picture'}-ai.webp`), new Set(lib.items.map((i) => i.name)));
    const bytes = new Uint8Array(await out.blob.arrayBuffer());
    const r = await safe(() => cms.call('library.put', { name }, bytes));
    if (!r.ok) return uploadFailure(r, lib.max);
    if (as === 'cover') {
      data = { ...data, cover: `${$currentSite?.origin ?? ''}/media/inline/${name}`, coverAlt: alt };
      changed();
    } else {
      aiBlock(wildFigure(name, alt, '', out.width, out.height));
    }
    return '';
  }

  // ---------- questions ----------
  const faq = $derived(faqOf(data));
  const setFaq = (next: Faq[]) => set('faq', next);
  async function addFaq() {
    setFaq([...faq, { q: '', a: '' }]);
    await tick();
    document.getElementById(`w-faq-q-${faq.length - 1}`)?.focus();
  }
  async function removeFaq(i: number) {
    setFaq(faq.filter((_, n) => n !== i));
    await tick();
    (document.getElementById(`w-faq-q-${Math.min(i, faq.length - 1)}`) ?? document.getElementById('w-faq-add'))?.focus();
  }

  // ---------- saving ----------
  let newId = ''; // the server draft a new post or a published one got at its first save
  let newKey = '';

  function requestKey(): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function stopSaver() {
    offSaver?.();
    offSaver = null;
    saver?.dispose();
    saver = null;
  }

  function mirror(a: Autosave) {
    const offs = [a.status.subscribe((v) => (saveStatus = v)), a.conflict.subscribe((v) => (conflict = v)), a.problem.subscribe((v) => (problem = v))];
    offSaver = () => offs.forEach((f) => f());
    saver = a;
  }

  /** The autosave of a post with no server draft yet: the first save makes the draft (`create`), then saves the text on it. */
  function attachLater(key: string, create: () => Record<string, unknown>, how: { clientKey?: string; opened?: string | null } = {}) {
    stopSaver();
    newId = '';
    newKey = how.clientKey ?? '';
    // a published post that moved on since it was opened is asked about, never written over (lib/firstSave.ts)
    const first = firstSave({
      create, opened: how.opened, userId: uid(),
      make: (b) => safe(() => cms.call('drafts.create', {}, b)),
      read: (id) => safe(() => cms.call('drafts.get', { draftId: id })),
      save: (id, s) => safe(() => cms.call('drafts.save', { draftId: id }, s)),
      made: (d) => {
        newId = d.id;
        a.setId(d.id);
        if (saver === a) draft = { ...d, liveSlug: d.liveSlug ?? draft?.liveSlug ?? null };
      },
    });
    const a: Autosave = autosave(key, { rev: 1, userId: uid(), save: first.save, base: how.opened, ...(how.clientKey ? { clientKey: how.clientKey } : {}) });
    mirror(a);
  }

  function attach(d: Draft) {
    stopSaver();
    mirror(autosave(d.id, { rev: d.rev, userId: uid(), save: (s) => safe(() => cms.call('drafts.save', { draftId: d.id }, s)) }));
  }

  // A copy of a published post kept on this computer that was written on an EARLIER version of the post (someone published a
  // change since). It is never put back by itself: that would undo the other person's change without a word. The person chooses.
  let olderCopy = $state<{ keys: string[]; text: Snapshot } | null>(null);
  function findOlder(slug0: string, oid: string | null) {
    olderCopy = null;
    const st = store();
    if (!st) return;
    const all: string[] = [];
    for (let i = 0; i < st.length; i++) {
      const k = st.key(i);
      if (k) all.push(k);
    }
    const prefix = storageKey('');
    const keys = olderLiveKeys(all, prefix, slug0, oid);
    for (const k of keys) {
      const c = readStored(st, k.slice(prefix.length));
      if (c && c.userId === uid()) {
        olderCopy = { keys, text: { data: cleanFacts(c.data), body: c.body, slug: slug0 } };
        return;
      }
    }
  }
  function dropOlder() {
    for (const k of olderCopy?.keys ?? []) store()?.removeItem(k);
    olderCopy = null;
  }
  async function useOlder() {
    const mine = olderCopy?.text;
    if (!mine) return;
    dropOlder();
    show(mine, slug);
    changed();
    notice = 'Your earlier text is back. Compare it with the post on the site before publishing.';
    await focusHeading();
  }

  /** Shows `from` (the server's text, or this person's own copy kept on this computer). */
  function show(from: Snapshot, slug0: string) {
    data = { ...from.data };
    // line ends as the text box has them (a file may come with \r\n): the place of the cursor is counted in the same text
    body = from.body.replace(/\r\n?/g, '\n');
    tagsText = listOf(from.data, 'tags').join(', ');
    paletteText = listOf(from.data, 'palette').join(', ');
    slug = from.slug ?? slug0;
    slugTouched = slug !== '' && slug !== slugFromTitle(text(from.data, 'title'));
    settle(true);
  }

  function start(d: Draft) {
    draft = d;
    if (d.liveSlug) {
      // text kept under the post itself: on this version of it, or on another one (then the person is asked)
      const prefix = storageKey('');
      const keys = Array.from({ length: store()?.length ?? 0 }, (_, i) => store()!.key(i) ?? '');
      adoptLiveCopy(store(), liveKey(d.liveSlug, d.baseBlob), d, uid(), d.baseBlob);
      for (const k of olderLiveKeys(keys, prefix, d.liveSlug, d.baseBlob)) adoptLiveCopy(store(), k.slice(prefix.length), d, uid(), null);
    }
    const stored = readStored(store(), d.id);
    const server = { data: d.data, body: d.body, slug: d.slug, rev: d.rev };
    const plan = restorePlan(stored, server, uid());
    show(plan === 'restore' || plan === 'conflict' ? stored! : server, d.slug);
    attach(d);
    const a = saver!;
    notice = '';
    if (plan === 'same') a.discard();
    else if (plan === 'restore') {
      notice = AUTOSAVE_TEXT.restored;
      touched = true;
      a.change(snapshot());
    } else if (plan === 'conflict') {
      touched = true;
      a.startConflict(d.rev, snapshot());
    }
  }

  /** A published post with no draft: its text and facts as the site has them; no server draft is made by opening it. */
  async function openLive(slug0: string): Promise<boolean> {
    const r = await safe(() => cms.call('posts.get', { slug: slug0 }));
    const v = r.ok ? (r.data as { live?: { data?: Record<string, unknown>; body?: string; oid?: string } | null; draft?: unknown } | null) : null;
    const own = v?.draft ? asDraft(v.draft) : null;
    if (own) {
      start(own);
      return true;
    }
    const live = v?.live;
    if (!live || typeof live.body !== 'string' || !live.data) return false;
    const server = { data: cleanFacts(live.data), body: live.body, slug: slug0, rev: 1 };
    draft = { id: '', slug: slug0, data: server.data, body: live.body, rev: 0, baseBlob: live.oid ?? null, liveSlug: slug0, authorId: uid(), updatedAt: 0, media: [], clientKey: null };
    const key = liveKey(slug0, live.oid);
    const stored = readStored(store(), key);
    if (!stored) findOlder(slug0, live.oid ?? null);
    const plan = restorePlan(stored, server, uid());
    show(plan === 'restore' || plan === 'conflict' ? stored! : server, slug0);
    slug = slug0;
    attachLater(key, () => ({ fromLive: slug0 }), { opened: live.oid ?? null });
    notice = '';
    if (plan === 'same' || plan === 'server') saver!.discard();
    else {
      notice = AUTOSAVE_TEXT.restored;
      touched = true;
      saver!.change(snapshot());
    }
    return true;
  }

  async function load() {
    loadError = '';
    const id = draft?.id || draftId;
    if (!id && liveSlug) {
      if (!(await openLive(liveSlug))) loadError = 'The post could not be opened. Try again.';
      return;
    }
    if (!id) {
      // a new post: this person's own copy of a new post left unsaved comes back
      const stored = readStored(store(), NEW_DRAFT);
      const mine = stored && stored.userId === uid() ? stored : null;
      draft = { id: '', slug: '', data: {}, body: '', rev: 0, baseBlob: null, liveSlug: null, authorId: uid(), updatedAt: 0, media: [], clientKey: null };
      show(mine ? { data: cleanFacts(mine.data), body: mine.body, slug: mine.slug } : { data: {}, body: '', slug: '' }, '');
      const key = mine?.clientKey && /^[A-Za-z0-9_-]{16,64}$/.test(mine.clientKey) ? mine.clientKey : requestKey();
      attachLater(NEW_DRAFT, () => ({ slug: '', data: {}, body: '', clientKey: key }), { clientKey: key });
      if (mine) {
        notice = AUTOSAVE_TEXT.restored;
        touched = true;
        saver!.change(snapshot());
      }
      return;
    }
    const r = await safe(() => cms.call('drafts.get', { draftId: id }));
    const d = r.ok ? asDraft(r.data) : null;
    if (!d) {
      loadError = 'The draft could not be opened. Try again.';
      return;
    }
    start(d);
  }

  async function flushAll(): Promise<boolean> {
    return saver ? saver.flush() : true;
  }

  async function save() {
    if (!saver || (isNew && !touched)) return;
    if (!saver.pending()) saver.change(snapshot());
    await saver.flush();
  }

  let changedAfterOpen = $state(false);
  async function reload() {
    changedAfterOpen = false;
    saver?.discard();
    notice = '';
    await load();
  }

  async function keepMine() {
    changedAfterOpen = false;
    await saver?.keepMine();
  }

  let askLeave = $state(false);
  async function back() {
    if (await flushAll()) onClose();
    else askLeave = true;
  }

  // ---------- publish ----------
  let publishOpen = $state(false);
  let publishBusy = $state(false);
  let publishMsg = $state('');
  let published = $state<{ commit: string; url: string | null; title: string; slug: string } | null>(null);
  let conflictData = $state<Conflict | null>(null);
  let ackBase = '';
  let ackNew = false;

  const publishDisabled = $derived(!saver || saveStatus === 'conflict' || (isNew && !touched) || !!conflictData || publishBusy);
  const publishLabel = $derived(!draft?.liveSlug ? PUBLISH_TEXT.publish : touched ? PUBLISH_TEXT.update : PUBLISH_TEXT.republish);
  const missing = $derived.by(() => {
    const own = missingForPublish(data, body, slug, site);
    return [...own, ...serverMissing.filter((s) => !own.some((o) => o.field === s.field))];
  });

  function openPublish() {
    if (publishDisabled) return;
    publishMsg = '';
    publishOpen = true;
  }

  async function doPublish() {
    if (publishBusy || !saver) return;
    publishBusy = true;
    publishMsg = 'Saving the text...';
    let saved = false;
    try {
      if (!saver.pending() && !(draft?.id || newId)) saver.change(snapshot()); // a published post opened and sent again as it is
      saved = await saver.flush();
    } catch {
      saved = false;
    }
    const id = draft?.id || newId;
    if (!saved || !id) {
      publishBusy = false;
      publishMsg = PUBLISH_TEXT.saveFirst;
      return;
    }
    if (missing.length) {
      publishBusy = false;
      publishMsg = PUBLISH_TEXT.fixErrors;
      return;
    }
    publishMsg = PUBLISH_TEXT.saving;
    const req: { rev: number; baseBlob?: string; asNew?: true } = { rev: saver.rev() };
    if (ackBase) req.baseBlob = ackBase;
    if (ackNew) req.asNew = true;
    const r = await safe(() => cms.call('drafts.publish', { draftId: id }, req));
    publishBusy = false;
    const done = r.ok ? asPublished(r.data) : null;
    if (done) {
      clearLocalCopies(store(), id, draft?.clientKey ?? (newKey || null));
      stopSaver();
      publishOpen = false;
      publishMsg = '';
      published = { commit: done.commit, url: done.url ?? (path ? `${getLiveOrigin()}${path}` : null), title, slug };
      await tick();
      document.getElementById('bs-title')?.focus();
      return;
    }
    if (!r.ok && r.error === 'draft_changed') {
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
    if (r.error === 'invalid' && r.fields && typeof r.fields === 'object') {
      serverMissing = Object.entries(r.fields as Record<string, unknown>)
        .filter((e): e is [string, string] => typeof e[1] === 'string')
        .map(([k, m]) => ({ field: (k in FIELD_LABEL ? k : 'body') as WildField, m }));
    }
    publishMsg = publishProblem(r).message;
  }

  async function republish() {
    conflictData = null;
    serverMissing = [];
    publishMsg = '';
    publishOpen = true;
    await tick();
    if (!missing.length) void doPublish();
  }

  async function useMine() {
    const live = conflictData?.live;
    if (!live) return;
    ackBase = live.oid;
    await republish();
  }

  async function asNew() {
    if (!conflictData || conflictData.live) return;
    ackNew = true;
    await republish();
  }

  async function startAgain() {
    const live = conflictData?.live;
    if (!live) return;
    ackBase = live.oid;
    conflictData = null;
    show({ data: cleanFacts(live.data), body: live.body, slug }, slug);
    changed();
    notice = PUBLISH_TEXT.replaced;
    await focusHeading();
  }

  async function focusHeading() {
    await tick();
    document.querySelector<HTMLElement>('.wed h1')?.focus();
  }

  /** From the publish dialog or a message: to the field it is about. */
  async function pick(field: WildField) {
    if (field === 'body') {
      if (previewOpen) previewOpen = false;
      await tick();
      bodyEl?.focus();
      return;
    }
    if (field === 'slug') slugOpen = true;
    else if (field !== 'title' && !panelOpen) togglePanel();
    await tick();
    const el = document.getElementById(`w-${field}`);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  }

  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented || document.querySelector('dialog[open]') || published) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  }

  const fieldErrors = $derived(problem?.fields ?? {});
  const saveText = $derived(isNew && !touched ? '' : (STATUS_LABEL[saveStatus] ?? ''));
  const saveWarn = $derived(saveStatus === 'offline' || saveStatus === 'conflict' || saveStatus === 'error');

  onMount(() => {
    void load();
    void loadAi();
    editorFlush.set(flushAll);
    // a save refused while the app was locked is sent once it is unlocked
    return locked.subscribe((v) => {
      if (!v && saver?.pending()) void saver.flush();
    });
  });

  onDestroy(() => {
    editorFlush.set(null);
    if (settleTimer) clearTimeout(settleTimer);
    stopSaver();
  });
</script>

<svelte:window onkeydown={keys} />

{#if publishOpen}
  <WildPublishDialog {title} {missing} {siteName} label={publishLabel} message={publishMsg} busy={publishBusy} onPublish={doPublish}
    onCancel={() => { publishOpen = false; publishMsg = ''; }} onPick={pick} />
{/if}
{#if askLeave}
  <ConfirmDialog title="Leave?" text={AUTOSAVE_TEXT.leave} confirmLabel="Leave" onConfirm={() => { askLeave = false; onClose(); }} onCancel={() => (askLeave = false)} />
{/if}

{#snippet fe(k: string)}
  {#if fieldErrors[k]}<p class="field-error" id="w-{k}-err" role="alert">{fieldErrors[k]}</p>{/if}
{/snippet}
{#snippet head(id: string, icon: IconName, label: string)}
  <h2 class="pc-title" id={id}><Icon name={icon} size={16} />{label}</h2>
{/snippet}

<div class="wed" class:ai-open={assistantOpen && !!aiInfo && !published} data-testid="wild-editor">
  <EditorTop heading={openedNew ? 'New post' : 'Edit post'} words={stats.words} minutes={stats.minutes} showActions={!published && !!draft}
    {panelOpen} onTogglePanel={togglePanel} {previewOpen} onPreview={togglePreview} bind:previewButton
    saveDisabled={!saver || saveStatus === 'conflict' || (isNew && !touched)} saveTitle={isNew && !touched ? 'Nothing to save yet.' : undefined} onSave={save}
    {canPublish} {publishLabel} {publishDisabled} publishTitle={isNew && !touched ? PUBLISH_TEXT.nothing : undefined} onPublish={openPublish}
    reviewLabel={PUBLISH_TEXT.review} reviewNote={PUBLISH_TEXT.reviewNote} onBack={back}
    assistant={!!aiInfo && !!draft} {assistantOpen} onAssistant={() => (assistantOpen ? void closeAssistant() : (assistantOpen = true))} bind:assistantButton />
  {#if aiInfo && draft && !published}
    <Assistant open={assistantOpen} info={aiInfo} read={aiRead} selection={aiSelection} heading={aiHeading} credit={false}
      canUsePictures={canAddPictures} pictureNote={AI_WORDS.libraryNote}
      seoLabels={{ seoTitle: 'Search title', metaDescription: 'Description', keywords: 'Keywords', excerpt: 'Excerpt' }}
      onClose={closeAssistant} onInsert={aiInsert} onTitle={setTitle} onSeo={aiSeo} onCorrection={aiCorrection} onPicture={aiPicture} />
  {/if}

  {#if loadError}
    <p class="form-error" role="alert">{loadError}</p>
    <button type="button" class="btn btn-secondary" onclick={load}>Try again</button>
  {/if}
  {#if notice}<p class="notice" role="status">{notice}</p>{/if}
  {#if conflict}
    <div class="banner" role="alert">
      <p>{changedAfterOpen ? SERVER_TEXT.draftChanged : AUTOSAVE_TEXT.conflict}</p>
      <div class="row">
        <button type="button" class="btn btn-secondary btn-sm" onclick={reload}>Reload</button>
        <button type="button" class="btn btn-primary btn-sm" onclick={keepMine}>Keep mine</button>
      </div>
    </div>
  {/if}
  {#if olderCopy && !published}
    <div class="banner" role="alert" data-testid="wild-older">
      <p>This post changed on the site after you last wrote here. Your earlier text is kept on this computer.</p>
      <div class="row">
        <button type="button" class="btn btn-secondary btn-sm" onclick={dropOlder}>Keep the site's version</button>
        <button type="button" class="btn btn-primary btn-sm" onclick={useOlder}>Use my text</button>
      </div>
    </div>
  {/if}
  {#if problem && !published}<p class="form-error" role="alert">{problem.message}</p>{/if}

  {#if !loadError && !draft && !published}
    <Loader label="Opening the post" />
  {/if}

  {#if published}
    <BuildStatus commit={published.commit} title={published.title} slug={published.slug} url={published.url} />
  {:else if draft}
    {#if conflictData}
      <ConflictView conflict={conflictData} {title} busy={publishBusy} onUseMine={useMine} onAsNew={asNew} onStartAgain={startAgain}
        onBack={async () => { conflictData = null; await focusHeading(); }} />
    {/if}
    <div class="body" hidden={!!conflictData} class:with-panel={panelOpen}>
      <div class="canvas">
        <div class="title-field">
          <label class="visually-hidden" for="w-title">Title</label>
          <textarea id="w-title" class="title-input" rows="1" placeholder="Post title" value={title} maxlength="200"
            oninput={(e) => setTitle(e.currentTarget.value.replace(/\n/g, ' '))}
            onkeydown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
            aria-describedby={fieldErrors.title ? 'w-title-err' : undefined} aria-invalid={fieldErrors.title ? 'true' : undefined}></textarea>
          {@render fe('title')}
        </div>
        <div class="address">
          {#if !slugOpen && !fieldErrors.slug}
            <p class="addr-line">
              <span class="addr-k">Address:</span> <span class="addr-v" data-testid="wild-address">{path ?? `/category/${slug || 'from-the-title'}/`}</span>
              {#if slugLocked}<span class="addr-k">Fixed after publishing</span>{:else}<button type="button" class="link-btn" onclick={async () => { slugOpen = true; await tick(); document.getElementById('w-slug')?.focus(); }}>Edit</button>{/if}
            </p>
          {/if}
          <div class="slug-field" hidden={!slugOpen && !fieldErrors.slug}>
            <label for="w-slug">Slug</label>
            <input id="w-slug" type="text" value={slug} oninput={(e) => setSlug(e.currentTarget.value)} disabled={slugLocked} spellcheck="false" autocomplete="off" maxlength="100"
              aria-describedby="w-slug-hint{fieldErrors.slug ? ' w-slug-err' : ''}" aria-invalid={fieldErrors.slug || (slug !== '' && !SLUG_RE.test(slug)) ? 'true' : undefined} />
            <p class="hint" id="w-slug-hint">{slugLocked ? 'The address cannot change after the post is published.' : 'Lowercase words and hyphens. It becomes the address.'}</p>
            {@render fe('slug')}
          </div>
        </div>

        <div class="tools" role="toolbar" aria-label="Insert a block" hidden={previewOpen}>
          {#each SNIPPETS as s (s.id)}
            <button type="button" class="tool" title={s.hint} onclick={() => insert(s)}>{s.label}</button>
          {/each}
        </div>

        {#if previewOpen}
          <section class="pv" aria-label="Preview" data-testid="wild-preview">
            <p class="pv-note">How the text reads. Pictures already on the site are shown; a new one appears once it is on the site. Links are not followed here.</p>
            {#if coverUrl && coverBroken !== coverUrl}
              <img class="pv-cover" src={coverUrl} alt={text(data, 'coverAlt')} onerror={() => (coverBroken = coverUrl)} data-testid="wild-preview-cover" />
            {/if}
            <h1 class="pv-title">{title || 'Untitled post'}</h1>
            {#if text(data, 'scientific')}<p class="pv-sci"><em>{text(data, 'scientific')}</em>{#if text(data, 'iucn')}{' · '}{IUCN_NAMES[text(data, 'iucn')] ?? text(data, 'iucn')}{/if}</p>{/if}
            {#if text(data, 'excerpt')}<p class="pv-lead">{text(data, 'excerpt')}</p>{/if}
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- previewHtml lets through only rebuilt, allow-listed tags (test/wildlife.test.ts) -->
            <div class="pv-body">{@html shown}</div>
          </section>
        {:else}
          <div class="text-field">
            <label class="visually-hidden" for="w-body">Text, written as HTML</label>
            <textarea id="w-body" class="body-input" bind:this={bodyEl} value={body} oninput={(e) => setBody(e.currentTarget.value)} onblur={keepSel} onselect={keepSel} onkeyup={keepSel} onpointerup={keepSel} spellcheck="true"
              placeholder="<h2>Introduction</h2>&#10;<p>Write the post here.</p>"
              aria-describedby="w-body-hint{fieldErrors.body ? ' w-body-err' : ''}" aria-invalid={fieldErrors.body ? 'true' : undefined}></textarea>
            <p class="hint" id="w-body-hint">The text is HTML. Use the blocks above for headings, lists, links, tables and fact boxes.</p>
            {@render fe('body')}
          </div>
        {/if}

        <p class="statusbar" role="status" aria-live="polite">
          <span class="counts">
            <span>{stats.words.toLocaleString('en')} {stats.words === 1 ? 'word' : 'words'}</span>
            <span class="seo-inline {seoInline.tone}" data-testid="wild-seo-inline">Score: {seoInline.score}/100</span>
          </span>
          {#if saveText}<span class="save" class:warn={saveWarn} data-testid="wild-save">{saveText}</span>{/if}
        </p>
      </div>

      <SidePanel open={panelOpen}>
        <SeoScore result={seo} testid="wild-seo-score" />

        <section class="pcard flat" aria-labelledby="wc-place">
          {@render head('wc-place', 'layout-dashboard', 'Organization')}
          <div class="field">
            <label for="w-category">Category</label>
            <select id="w-category" value={text(data, 'category')} onchange={(e) => setCategory(e.currentTarget.value)}>
              <option value="">Choose a category</option>
              {#each site.categories as c (c.slug)}<option value={c.slug}>{c.name}</option>{/each}
            </select>
            {@render fe('category')}
          </div>
          <div class="field">
            <label for="w-label">Label</label>
            <select id="w-label" value={labelNameOf(site, text(data, 'category'), text(data, 'label'))} onchange={(e) => set('label', e.currentTarget.value)} disabled={!labels.length}>
              <option value="">{labels.length ? 'Choose a label' : 'No labels in this category'}</option>
              {#each labels as l (l.slug)}<option value={l.name}>{l.name}</option>{/each}
            </select>
            {@render fe('label')}
          </div>
          <div class="field">
            <label for="w-scientific">Scientific name</label>
            <input id="w-scientific" type="text" value={text(data, 'scientific')} oninput={(e) => set('scientific', e.currentTarget.value)} maxlength="200" spellcheck="false" placeholder="Panthera leo" />
            {@render fe('scientific')}
          </div>
          <div class="field">
            <label for="w-iucn">Red List status</label>
            <select id="w-iucn" value={text(data, 'iucn')} onchange={(e) => set('iucn', e.currentTarget.value)} aria-describedby="w-iucn-hint">
              {#each iucn as k (k)}<option value={k}>{IUCN_NAMES[k] ?? k}{k ? ` (${k})` : ''}</option>{/each}
            </select>
            <p class="hint" id="w-iucn-hint">The IUCN Red List category of the species, when the post is about one.</p>
            <div class="rl">
              <button type="button" class="btn btn-secondary btn-sm" disabled={!text(data, 'scientific').trim() || redList.busy} onclick={checkRedList} data-testid="wild-redlist">
                {redList.busy ? 'Checking…' : 'Check the Red List'}
              </button>
              {#if redList.line}
                <p class="rl-line" class:bad={redList.bad} role="status" data-testid="wild-redlist-line">{redList.line}</p>
              {/if}
            </div>
            {@render fe('iucn')}
          </div>
        </section>

        <section class="pcard flat" aria-labelledby="wc-summary">
          {@render head('wc-summary', 'file-text', 'Summary')}
          <div class="field">
            <label for="w-excerpt">Excerpt</label>
            <textarea id="w-excerpt" rows="3" value={text(data, 'excerpt')} oninput={(e) => set('excerpt', e.currentTarget.value.replace(/\n/g, ' '))} maxlength="400" aria-describedby="w-excerpt-hint"></textarea>
            <p class="hint" id="w-excerpt-hint">Shown on cards and at the top of the post. {text(data, 'excerpt').length} of 400 characters.</p>
            {@render fe('excerpt')}
          </div>
          <div class="field">
            <label for="w-description">Description</label>
            <textarea id="w-description" rows="3" value={text(data, 'description')} oninput={(e) => set('description', e.currentTarget.value.replace(/\n/g, ' '))} maxlength="400" aria-describedby="w-description-hint"></textarea>
            <p class="hint" id="w-description-hint">For search results. {text(data, 'description').length} of 400 characters.</p>
            {@render fe('description')}
          </div>
          <div class="field">
            <label for="w-metaTitle">Search title</label>
            <input id="w-metaTitle" type="text" value={text(data, 'metaTitle')} oninput={(e) => set('metaTitle', e.currentTarget.value)} maxlength="200" aria-describedby="w-metaTitle-hint" />
            <p class="hint" id="w-metaTitle-hint">Left empty, the title is used.</p>
            {@render fe('metaTitle')}
          </div>
          <div class="field">
            <label for="w-keywords">Keywords</label>
            <input id="w-keywords" type="text" value={text(data, 'keywords')} oninput={(e) => set('keywords', e.currentTarget.value)} maxlength="500" />
            {@render fe('keywords')}
          </div>
          <div class="field">
            <label for="w-tags">Tags</label>
            <input id="w-tags" type="text" value={tagsText} oninput={(e) => setList('tags', e.currentTarget.value)} aria-describedby="w-tags-hint" />
            <p class="hint" id="w-tags-hint">Separated by commas.</p>
            {@render fe('tags')}
          </div>
        </section>

        <section class="pcard flat" aria-labelledby="wc-cover">
          {@render head('wc-cover', 'image', 'Cover')}
          <div class="field">
            <label for="w-cover">Picture address</label>
            <input id="w-cover" type="url" value={text(data, 'cover')} oninput={(e) => set('cover', e.currentTarget.value.trim())} maxlength="500" spellcheck="false" placeholder="https://" aria-describedby="w-cover-hint" />
            <p class="hint" id="w-cover-hint">The web address of the picture file. Use a picture you may publish.</p>
            {@render fe('cover')}
            {#if coverUrl && coverBroken !== coverUrl}
              <img class="cover-thumb" src={coverUrl} alt="" onerror={() => (coverBroken = coverUrl)} data-testid="wild-cover-thumb" />
            {:else if coverUrl}
              <p class="hint" role="status">The picture could not be loaded from this address.</p>
            {/if}
          </div>
          <div class="field">
            <label for="w-coverCaption">Credit and licence</label>
            <textarea id="w-coverCaption" rows="2" value={text(data, 'coverCaption')} oninput={(e) => set('coverCaption', e.currentTarget.value.replace(/\n/g, ' '))} maxlength="600"></textarea>
            {@render fe('coverCaption')}
          </div>
          <div class="field">
            <label for="w-coverAlt">Description of the picture</label>
            <input id="w-coverAlt" type="text" value={text(data, 'coverAlt')} oninput={(e) => set('coverAlt', e.currentTarget.value)} maxlength="300" aria-describedby="w-coverAlt-hint" />
            <p class="hint" id="w-coverAlt-hint">Read aloud to people who cannot see it.</p>
            {@render fe('coverAlt')}
          </div>
          <div class="field">
            <label for="w-palette">Colours</label>
            <input id="w-palette" type="text" value={paletteText} oninput={(e) => setList('palette', e.currentTarget.value)} spellcheck="false" placeholder="#0c4a1a, #3aa15a" aria-describedby="w-palette-hint" />
            {#if listOf(data, 'palette').length}
              <p class="swatches" aria-hidden="true">{#each listOf(data, 'palette') as c, i (i)}{#if /^#[0-9a-fA-F]{6}$/.test(c)}<span style:background={c}></span>{/if}{/each}</p>
            {/if}
            <p class="hint" id="w-palette-hint">Up to 6 colours of the picture, written like #0c4a1a.</p>
            {@render fe('palette')}
          </div>
        </section>

        <section class="pcard flat" aria-labelledby="wc-faq">
          {@render head('wc-faq', 'circle-help', 'Questions')}
          {#each faq as f, i (i)}
            <fieldset class="faq">
              <legend>Question {i + 1}</legend>
              <div class="field">
                <label for="w-faq-q-{i}">Question</label>
                <input id="w-faq-q-{i}" type="text" value={f.q} oninput={(e) => setFaq(faq.map((x, n) => (n === i ? { ...x, q: e.currentTarget.value } : x)))} maxlength="300" />
              </div>
              <div class="field">
                <label for="w-faq-a-{i}">Answer</label>
                <textarea id="w-faq-a-{i}" rows="3" value={f.a} oninput={(e) => setFaq(faq.map((x, n) => (n === i ? { ...x, a: e.currentTarget.value.replace(/\n/g, ' ') } : x)))} maxlength="2000"></textarea>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" onclick={() => removeFaq(i)} aria-label="Remove question {i + 1}">Remove</button>
            </fieldset>
          {/each}
          <div class="field" id="w-faq" tabindex="-1">
            <button type="button" class="btn btn-secondary btn-sm" id="w-faq-add" onclick={addFaq} disabled={faq.length >= 30}>Add a question</button>
            {@render fe('faq')}
          </div>
        </section>
      </SidePanel>
    </div>
  {/if}
</div>

<style>
  .wed { container: editor / inline-size; max-width: 110rem; }
  /* the assistant is a sheet at the right edge: the editor moves over, so the text and the top bar's actions stay in sight */
  .wed.ai-open { padding-right: calc(var(--assistant-w) - 1rem); }
  .rl { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; }
  .rl-line { margin: 0; font-size: 0.875rem; font-weight: 500; color: var(--t-ok); }
  .rl-line.bad { color: var(--err); }
  .notice { margin: 0 0 1rem; padding: 0.5rem 0.75rem; font-weight: 500; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .banner {
    display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; margin: 0 0 1rem; padding: 0.75rem 1rem;
    background: var(--t-surface-strong); border: 1px solid var(--t-danger); border-radius: var(--radius-sm);
  }
  .banner p { margin: 0; font-weight: 500; color: var(--t-text); }
  .banner .row { display: flex; gap: 0.5rem; }

  /* the text beside the panel; under 56rem of room the panel goes under the text */
  .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; align-items: start; }
  .body[hidden] { display: none; }
  @container editor (min-width: 56rem) {
    .body.with-panel { grid-template-columns: minmax(0, 1fr) 20rem; }
  }
  .canvas { min-width: 0; display: grid; gap: 0.5rem; width: 100%; max-width: 56rem; margin-inline: auto; }

  .title-field { display: grid; gap: 0.125rem; }
  .title-input {
    width: 100%; min-height: 0; padding: 0.125rem 0; font: inherit; font-size: 2rem; font-weight: 500; line-height: 1.25; color: var(--t-text);
    background: transparent; border: 0; border-bottom: 1px solid transparent; border-radius: 0; resize: none; field-sizing: content; overflow: hidden;
  }
  .title-input::placeholder { color: var(--t-text-muted); }
  .title-input:focus { outline: none; border-bottom-color: var(--t-focus); }
  .address { display: grid; gap: 0.25rem; padding-bottom: 0.25rem; }
  .addr-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.5rem; margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .addr-v { min-width: 0; overflow-wrap: anywhere; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
  .addr-line .link-btn { min-height: 1.5rem; padding: 0 0.25rem; font-size: 0.8125rem; }
  .slug-field { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 0.25rem 0.5rem; }
  .slug-field[hidden] { display: none; }
  .slug-field label { font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }
  .slug-field input { min-height: 2rem; padding: 0.25rem 0.5rem; font-size: 0.875rem; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
  .slug-field .hint, .slug-field :global(.field-error) { grid-column: 2; margin: 0; }

  /* the blocks to insert: one row that wraps, stuck under the top bar while the text scrolls */
  .tools {
    position: sticky; top: var(--topbar-h); z-index: 20; display: flex; flex-wrap: wrap; gap: 0.25rem; padding: 0.5rem 0;
    background: var(--t-page); border-bottom: 1px solid var(--t-hairline);
  }
  .tools[hidden] { display: none; }
  .tool {
    min-height: 2rem; padding: 0.25rem 0.75rem; font: inherit; font-size: 0.8125rem; font-weight: 500; color: var(--t-text);
    background: transparent; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); cursor: pointer;
  }
  .tool:hover { background: var(--t-accent-soft); }
  .tool:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }

  .text-field { display: grid; gap: 0.5rem; }
  .body-input {
    width: 100%; min-height: 28rem; padding: 0.75rem 1rem; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.875rem; line-height: 1.75;
    color: var(--t-text); background: var(--t-surface); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); resize: vertical; field-sizing: content;
    tab-size: 2; overflow-wrap: anywhere;
  }
  .body-input:focus { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .statusbar { display: flex; justify-content: space-between; gap: 1rem; margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .statusbar .warn { color: var(--t-danger); font-weight: 500; }
  .counts { display: flex; flex-wrap: wrap; gap: 0 1rem; min-width: 0; }
  .seo-inline { font-weight: 500; color: var(--t-danger); }
  .seo-inline.ok { color: var(--t-warn); }
  .seo-inline.good { color: var(--t-ok); }

  .pcard { padding: 1rem 1.25rem 0.25rem; border-radius: var(--radius); min-width: 0; }
  .pc-title { display: flex; align-items: center; gap: 0.5rem; margin: 0 0 1rem; font-size: 1rem; font-weight: 500; }
  .pcard select, .pcard input, .pcard textarea { width: 100%; }
  .swatches { display: flex; gap: 0.25rem; margin: 0; }
  .swatches span { width: 1.5rem; height: 1.5rem; border-radius: 4px; border: 1px solid var(--t-hairline); }
  .faq { margin: 0 0 1rem; padding: 0.75rem; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); min-width: 0; }
  .faq legend { padding: 0 0.25rem; font-size: 0.8125rem; font-weight: 500; color: var(--t-text-muted); }

  /* the preview: the text as it reads, on the app's own surfaces */
  .pv { padding: 1rem 1.25rem 1.5rem; background: var(--t-surface); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); min-width: 0; overflow-wrap: anywhere; }
  .pv-note { margin: 0 0 1rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .pv-title { margin: 0 0 0.25rem; font-size: 1.75rem; font-weight: 500; line-height: 1.25; }
  .pv-sci { margin: 0 0 0.5rem; color: var(--t-text-muted); }
  .pv-lead { margin: 0 0 1rem; font-size: 1.0625rem; color: var(--t-text); }
  .pv-body { font-size: 1rem; line-height: 1.75; color: var(--t-text); }
  .pv-body :global(h2) { margin: 1.5rem 0 0.5rem; font-size: 1.375rem; font-weight: 500; }
  .pv-body :global(h3) { margin: 1.25rem 0 0.5rem; font-size: 1.125rem; font-weight: 500; }
  .pv-body :global(h4) { margin: 1rem 0 0.5rem; font-size: 1rem; font-weight: 500; }
  .pv-body :global(p) { margin: 0 0 1rem; }
  .pv-body :global(ul), .pv-body :global(ol) { margin: 0 0 1rem; padding-left: 1.5rem; }
  .pv-body :global(.table-wrap) { overflow-x: auto; margin: 0 0 1rem; }
  .pv-body :global(table) { width: 100%; border-collapse: collapse; font-size: 0.875rem; font-variant-numeric: tabular-nums; }
  .pv-body :global(th), .pv-body :global(td) { padding: 0.5rem 0.75rem; text-align: left; vertical-align: top; border-bottom: 1px solid var(--t-hairline); }
  .pv-body :global(th) { font-weight: 500; color: var(--t-text-muted); }
  .pv-body :global(blockquote) { margin: 0 0 1rem; padding: 0.75rem 1rem; background: var(--t-surface-strong); border-left: 3px solid var(--t-hairline); border-radius: 0 8px 8px 0; }
  .pv-body :global(blockquote.wu-funfact), .pv-body :global(blockquote.wu-story), .pv-body :global(blockquote.wu-inspiration) { border-left-color: var(--link); }
  .pv-body :global(blockquote > p:last-child) { margin-bottom: 0; }
  .pv-body :global(figure) { margin: 0 0 1rem; }
  .pv-body :global(figcaption) { margin-top: 0.25rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .pv-cover { display: block; width: 100%; max-height: 22rem; object-fit: cover; border-radius: var(--radius); margin: 0 0 1rem; background: var(--t-surface-strong); }
  .cover-thumb { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; margin-top: 0.5rem; border-radius: var(--radius-sm); border: 1px solid var(--t-hairline); background: var(--t-surface-strong); }
  .pv-body :global(.pv-img) { display: block; max-width: 100%; height: auto; margin: 0 auto; border-radius: var(--radius-sm); }
  .pv-body :global(.pv-pic) { display: block; padding: 1.5rem 1rem; text-align: center; font-size: 0.875rem; color: var(--t-text-muted); background: var(--t-surface-strong); border: 1px dashed var(--t-hairline); border-radius: var(--radius-sm); }
  .pv-body :global(.pv-link) { color: var(--link); text-decoration: underline; cursor: default; }
</style>
