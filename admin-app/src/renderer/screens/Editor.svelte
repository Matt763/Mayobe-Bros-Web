<script lang="ts">
  // The post editor: the fields, a Markdown text editor (CodeMirror) with a toolbar for the site's syntax, the live
  // preview (the site's own code and stylesheet) and the build's checks, live. Autosave keeps every change on this
  // computer at once and saves it 3 s after the last change; Save saves now. Publish (owner and admin) saves first,
  // asks in PublishDialog (errors block, warnings need a reason), then shows the build (BuildStatus) or, when the live
  // post changed after the draft started, both versions (ConflictView). Publishers see "Send for review" (Phase 2).
  // A new post (draftId null) has no server draft until its first change: then one is made and autosave takes over.
  import { onMount, onDestroy, tick } from 'svelte';
  import { EditorView, keymap } from '@codemirror/view';
  import { EditorState } from '@codemirror/state';
  import { basicSetup } from 'codemirror';
  import { markdown as mdLang } from '@codemirror/lang-markdown';
  import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
  import { tags as t } from '@lezer/highlight';
  import { cms, safe } from '../lib/cms';
  import { me, editorFlush, locked } from '../lib/stores';
  import { asDraft, cleanData, type Draft, type PostRow, type Site } from '../lib/posts';
  import { autosave, readStored, restorePlan, AUTOSAVE_TEXT, NEW_DRAFT, type Autosave, type Snapshot } from '../lib/autosave';
  import { runChecks, locate, FIELD_NAMES, type CheckField, type CheckItem } from '../lib/checks';
  import { TOOLS, toolEdit, type ToolKind } from '../lib/toolbar';
  import FieldsForm from '../components/FieldsForm.svelte';
  import QualityPanel from '../components/QualityPanel.svelte';
  import Preview from '../components/Preview.svelte';
  import PicturePicker from '../components/PicturePicker.svelte';
  import { insertAt, picturesInBody, removePicture, PICTURE_TEXT } from '../lib/picture';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import PublishDialog from '../components/PublishDialog.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import ConflictView from '../components/ConflictView.svelte';
  import {
    PUBLISH_TEXT, REASON_MIN, reasonLength, asPublished, asConflict, publishProblem, clearLocalCopies, postUrl, type Conflict,
  } from '../lib/publish';

  let {
    draftId,
    fresh = {},
    site,
    posts,
    onClose,
  }: { draftId: string | null; fresh?: Record<string, unknown>; site: Site; posts: PostRow[]; onClose: () => void } = $props();

  let draft = $state<Draft | null>(null);
  let loadError = $state('');
  let data = $state<Record<string, unknown>>({});
  let body = $state('');
  let slug = $state('');
  let media = $state(new Map<string, string>());
  let notice = $state('');
  let saver = $state<Autosave | null>(null);
  let host: HTMLDivElement | undefined = $state();
  let view: EditorView | null = null;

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

  const otherSlugs = $derived(posts.filter((p) => (!draft?.id || p.draftId !== draft.id) && p.slug !== draft?.liveSlug && p.slug).map((p) => p.slug));
  const checks = $derived(
    runChecks(settled.data, settled.body, { slug: settled.slug, categories: site.categories, assetNames: site.assetNames, media: [...media.keys()], otherSlugs }),
  );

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
    saver?.change(snapshot());
    settle();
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
    let a!: Autosave;
    const save = async (s: Snapshot & { rev: number }) => {
      let rev = s.rev;
      if (!newId) {
        const r = await safe(() => cms.call('drafts.create', {}, { slug: '', data: {}, body: '', clientKey }));
        const d = r.ok ? asDraft(r.data) : null;
        if (!d) return r.ok ? ({ ok: false, status: 0, error: 'bad_arguments' } as const) : r;
        newId = d.id;
        a.setId(d.id);
        rev = d.rev; // the same request key may answer a draft that a lost save already reached
        if (saver === a) draft = d;
      }
      const id = newId;
      return safe(() => cms.call('drafts.save', { draftId: id }, { ...s, rev }));
    };
    a = autosave(NEW_DRAFT, { rev: 1, userId: $me?.id ?? 0, clientKey, save });
    mirror(a);
  }

  /** Save what is waiting now (Save, leaving, signing out, unlocking). True when nothing is left unsaved. */
  async function flushAll(): Promise<boolean> {
    return saver ? saver.flush() : true;
  }

  // ---------- pictures ----------
  let pictureOpen = $state(false);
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

  function applyTool(kind: ToolKind): boolean {
    if (!view) return false;
    if (kind === 'picture') {
      // a picture from this computer: the picker (made to the site's rules, uploaded, then put at the cursor)
      pictureOpen = !pictureOpen;
      if (pictureOpen) void tick().then(() => document.getElementById('inline-picture')?.querySelector('button')?.focus());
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
    { tag: [t.link, t.url], color: 'var(--link)' },
    { tag: t.monospace, color: 'var(--text-2)' },
    { tag: t.quote, color: 'var(--text-2)', fontStyle: 'italic' },
  ]);

  function makeView(text: string) {
    if (!host) return;
    const toolKeys = TOOLS.filter((t) => t.key).map((t) => ({ key: t.key!, run: () => applyTool(t.kind), preventDefault: true }));
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: text,
        extensions: [
          keymap.of(toolKeys),
          basicSetup,
          mdLang(),
          syntaxHighlighting(mdStyle),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-labelledby': 'body-label', 'aria-describedby': 'body-hint', 'aria-multiline': 'true', role: 'textbox', spellcheck: 'true' }),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged || quiet) return;
            body = u.state.doc.toString();
            changed();
          }),
        ],
      }),
    });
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
    const stored = readStored(globalThis.localStorage ?? null, d.id);
    const server = { data: d.data, body: d.body, slug: d.slug, rev: d.rev };
    const plan = restorePlan(stored, server, uid);
    const from = plan === 'restore' || plan === 'conflict' ? stored! : server;
    data = { ...from.data };
    slug = from.slug ?? d.slug;
    setText(from.body);
    attach(d);
    const a = saver!;
    notice = '';
    if (plan === 'same') a.discard();
    else if (plan === 'restore') {
      notice = AUTOSAVE_TEXT.restored;
      a.change(snapshot());
    } else if (plan === 'conflict') {
      a.startConflict(d.rev, snapshot());
    }
    settle(true);
  }

  async function load() {
    loadError = '';
    const id = draft?.id || draftId;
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

  const asItems = (list: string[]): CheckItem[] => list.map((m) => ({ m, ...locate(m, settled.body) }));
  const merge = (a: CheckItem[], b: CheckItem[]) => [...a, ...b.filter((x) => !a.some((y) => y.m === x.m))];
  const dialogErrors = $derived(merge(asItems(checks.errors), serverErrors));
  const dialogWarnings = $derived(merge(asItems(checks.warnings), serverWarnings));
  const publishDisabled = $derived(!saver || saveStatus === 'conflict' || (isNew && !touched) || !!conflictData || publishBusy);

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
    const req: { reason?: string; baseBlob?: string; asNew?: true } = {};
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

  async function reload() {
    saver?.discard();
    notice = '';
    await load();
  }

  async function keepMine() {
    await saver?.keepMine();
  }

  // Leaving with text the server has not taken: ask (the copy stays on this computer), never drop it silently
  let askLeave = $state(false);
  async function back() {
    if (await flushAll()) onClose();
    else askLeave = true;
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
    const el = document.getElementById(`f-${field}`);
    const details = el?.closest('details');
    if (details && !details.open) {
      details.open = true;
      await tick();
    }
    el?.focus();
  }

  onMount(() => {
    void load();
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
    view?.destroy();
  });
</script>

{#if publishOpen}
  <PublishDialog title={typeof settled.data.title === 'string' ? settled.data.title : ''} errors={dialogErrors} warnings={dialogWarnings}
    message={publishMsg} busy={publishBusy} bind:reason onPublish={doPublish} onCancel={() => { publishOpen = false; publishMsg = ''; }} onPick={pick} />
{/if}
{#if askLeave}
  <ConfirmDialog title="Leave?" text={AUTOSAVE_TEXT.leave} confirmLabel="Leave" onConfirm={() => { askLeave = false; onClose(); }} onCancel={() => (askLeave = false)} />
{/if}

<div class="editor">
  <div class="top">
    <button type="button" class="btn btn-secondary btn-sm" onclick={back}>All posts</button>
    <h1 tabindex="-1">Edit post</h1>
    {#if !published}
      <div class="save">
        <span class="state" data-testid="save-state" role="status" class:warn={saveStatus === 'offline' || saveStatus === 'conflict' || saveStatus === 'error'}>{isNew && !touched ? '' : (STATUS_LABEL[saveStatus] ?? '')}</span>
        <button type="button" class="btn btn-secondary btn-sm" onclick={save} disabled={!saver || saveStatus === 'conflict' || (isNew && !touched)} title={isNew && !touched ? 'Nothing to save yet.' : undefined}>Save</button>
        {#if canPublish}
          <button type="button" class="btn btn-primary btn-sm" onclick={openPublish} disabled={publishDisabled}
            title={isNew && !touched ? PUBLISH_TEXT.nothing : undefined}>{PUBLISH_TEXT.publish}</button>
        {:else}
          <button type="button" class="btn btn-primary btn-sm" disabled aria-describedby="review-note">{PUBLISH_TEXT.review}</button>
          <span class="note" id="review-note">{PUBLISH_TEXT.reviewNote}</span>
        {/if}
      </div>
    {/if}
  </div>

  {#if loadError}
    <p class="form-error" role="alert">{loadError}</p>
    <button type="button" class="btn btn-secondary" onclick={load}>Try again</button>
  {/if}
  {#if notice}<p class="notice" role="status">{notice}</p>{/if}
  {#if conflict}
    <div class="banner" role="alert">
      <p>{AUTOSAVE_TEXT.conflict}</p>
      <div class="row">
        <button type="button" class="btn btn-secondary btn-sm" onclick={reload}>Reload</button>
        <button type="button" class="btn btn-primary btn-sm" onclick={keepMine}>Keep mine</button>
      </div>
    </div>
  {/if}
  {#if problem}<p class="form-error" role="alert">{problem.message}</p>{/if}

  {#if published}
    <BuildStatus commit={published.commit} title={published.title} slug={published.slug} url={published.url} />
  {:else if draft}
    {#if conflictData}
      <ConflictView conflict={conflictData} title={typeof data.title === 'string' ? data.title : ''} busy={publishBusy} onUseMine={useMine} onAsNew={asNew} onStartAgain={startAgain} onBack={conflictBack} />
    {/if}
    <!-- kept in the page under the conflict view: the text editor must not be destroyed while it is hidden -->
    <div class="cols" hidden={!!conflictData}>
      <div class="write">
        <FieldsForm bind:data bind:slug {slugLocked} {site} {canPickAuthor} {myName} live={!!draft.liveSlug}
          fieldErrors={problem?.fields ?? {}} onChange={changed} {taken} {media} {ensureDraft} {onMedia} />
        <div class="body-field">
          <div class="label-row">
            <span class="label" id="body-label">Text</span>
            <span class="hint" id="body-hint">Markdown. Ctrl+Alt+2 and Ctrl+Alt+3 make headings, Ctrl+K a link.</span>
          </div>
          <div class="toolbar" role="toolbar" aria-label="Insert" aria-controls="body-editor">
            {#each TOOLS as t (t.kind)}
              <button type="button" aria-label={t.label} title={t.keyHint ? `${t.label} (${t.keyHint})` : t.label} onclick={() => applyTool(t.kind)}
                aria-expanded={t.kind === 'picture' ? pictureOpen : undefined} aria-controls={t.kind === 'picture' ? 'inline-picture' : undefined}>{t.short}</button>
            {/each}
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
          <div class="cm" id="body-editor" bind:this={host}></div>
        </div>
      </div>
      <div class="side">
        <Preview data={settled.data} body={settled.body} {media} />
        <QualityPanel errors={checks.errors} warnings={checks.warnings} body={settled.body} onPick={pick} />
      </div>
    </div>
  {:else if !loadError}
    <p class="muted" role="status">Opening the draft</p>
  {/if}
</div>

<style>
  .editor { max-width: 110rem; }
  .top { display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
  .top h1 { margin: 0; flex: 1; }
  .save { display: flex; align-items: center; gap: 0.75rem; }
  .state { font-size: 0.875rem; font-weight: 600; color: var(--ok); }
  .state.warn { color: var(--err); }
  .note { font-size: 0.8125rem; font-weight: 600; color: var(--text-2); }
  .notice { margin: 0 0 1rem; padding: 0.6rem 0.8rem; font-weight: 600; color: var(--text); background: var(--soft); border-radius: 8px; }
  .banner { display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; margin: 0 0 1rem; padding: 0.7rem 0.9rem; background: var(--bg-alt); border: 1px solid var(--err); border-radius: 8px; }
  .banner p { margin: 0; font-weight: 600; color: var(--text); }
  .banner .row { display: flex; gap: 0.5rem; }
  .cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1.5rem; align-items: start; }
  .cols[hidden] { display: none; }
  .side { position: sticky; top: 1rem; display: grid; grid-template-rows: minmax(26rem, 62vh) auto; gap: 1rem; max-height: calc(100vh - 2rem); overflow: auto; }
  .body-field { display: grid; gap: 0.4rem; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 0.3rem; }
  .toolbar button {
    min-height: 2rem; padding: 0.2rem 0.5rem; font: inherit; font-size: 0.8125rem; font-weight: 600; color: var(--text-2);
    background: var(--surface); border: 1px solid var(--line); border-radius: 6px; cursor: pointer;
  }
  .toolbar button:hover { background: var(--bg-alt); color: var(--text); }
  .inline-list { display: grid; gap: 0.35rem; }
  .inline-list ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; }
  .inline-list li { display: flex; align-items: center; gap: 0.6rem; font-size: 0.875rem; color: var(--text-2); }
  .inline-list img { width: 3.5rem; height: 2.25rem; object-fit: cover; border-radius: 4px; border: 1px solid var(--line-soft); }
  .inline-list code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .cm { border: 1px solid var(--line); border-radius: 8px; background: var(--bg); min-height: 28rem; overflow: hidden; }
  .cm :global(.cm-editor) { min-height: 28rem; color: var(--text); background: var(--bg); font-size: 0.9375rem; }
  .cm :global(.cm-editor.cm-focused) { outline: 2px solid var(--text); outline-offset: 0; }
  .cm :global(.cm-scroller) { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; line-height: 1.6; }
  .cm :global(.cm-content) { caret-color: var(--text); padding: 0.75rem 0; }
  .cm :global(.cm-gutters) { background: var(--bg-alt); color: var(--text-3); border-right: 1px solid var(--line-soft); }
  .cm :global(.cm-activeLine), .cm :global(.cm-activeLineGutter) { background: color-mix(in srgb, var(--soft) 45%, transparent); }
  .cm :global(.cm-selectionBackground), .cm :global(.cm-focused .cm-selectionBackground) { background: color-mix(in srgb, var(--link) 30%, transparent) !important; }
  .cm :global(.cm-cursor) { border-left-color: var(--text); }
  @media (max-width: 1100px) {
    .cols { grid-template-columns: minmax(0, 1fr); }
    .side { position: static; max-height: none; }
  }
</style>
