<script lang="ts">
  // Pages (Phase E; owner and admin, the server refuses everyone else): the words on the site's own pages. The list is grouped Legal
  // (owner only), Company and Made by the site (not changed here, with the reason). The editor is a plain text box over the page's HTML
  // body: the site's {{tokens}} are highlighted and locked, the server's own rules run while the person types (the same file the server
  // and the commit guard read), a sandboxed preview shows the page, and Publish asks first (a policy page shows the lines that change,
  // needs a reason and a read). A save is ONE commit like a post's; the build is followed to Live. A page that changed on the website
  // meanwhile is a conflict: load the new version, then put your text back.
  import { onMount, onDestroy, tick } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { SITE_ORIGIN } from '../lib/publish';
  import { toWebp, convertErrorOf, dataUrlOf, PICTURE_TEXT } from '../lib/picture';
  import { isBanner, toBase64 } from '../lib/sitePictures';
  import { renderPagePreview } from '../lib/pagePreview';
  import { PREVIEW_SANDBOX } from '../lib/preview';
  import {
    PAGES_TEXT as T, asPageList, asPage, groupPages, pageFailure, pageChecks, lockedEdit, highlightHtml, changedLineCount, pagePicturesIn,
    pageImageName, pageImageHtml, type PageRow, type PageView, type PageFailure,
  } from '../lib/pagesApp';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import PageDialog from './PageDialog.svelte';
  import { guardUnsaved } from '../lib/unsaved';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  type Pic = { name: string; b64: string; url: string };
  let rows = $state<PageRow[] | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let view = $state<PageView | null>(null);
  let opening = $state('');
  let draft = $state('');
  let mine = $state<string | null>(null); // my text, kept while the new live version is shown
  let lockNote = $state('');
  let conflict = $state<PageFailure | null>(null);
  let failure = $state('');
  let dialogOpen = $state(false);
  let saving = $state(false);
  let dialogError = $state('');
  let done = $state<{ commit: string; title: string; slug: string } | null>(null);
  let unchangedNote = $state(false);
  let leaveAsk = $state(false);
  let pics = $state<Pic[]>([]);
  let altText = $state('');
  let picError = $state('');
  let picBusy = $state(false);
  let dark = $state(window.matchMedia('(prefers-color-scheme: dark)').matches);
  let phone = $state(false);
  let showPreview = $state(true);
  let ta: HTMLTextAreaElement | undefined = $state();
  let mirror: HTMLPreElement | undefined = $state();
  let sel = 0;
  let gone = false;
  onDestroy(() => {
    gone = true;
    view = null;
    draft = '';
    mine = null;
    pics = [];
  });

  const groups = $derived(rows ? groupPages(rows) : []);
  const checks = $derived(view ? pageChecks(view.body, draft) : []);
  const dirty = $derived(view ? draft !== view.body : false);
  const changed = $derived(view ? changedLineCount(view.body, draft) : 0);
  const media = $derived(new Map(pics.map((p) => [p.name, p.url])));
  const previewHtml = $derived(view ? renderPagePreview(view.title, draft, { media, dark, width: phone ? 'phone' : 'desktop' }) : '');
  onDestroy(guardUnsaved(() => dirty || mine !== null));
  const canPublish = $derived(Boolean(view?.canEdit) && dirty && checks.length === 0 && !saving);

  async function load() {
    loading = !rows;
    loadError = '';
    const r = await safe(() => cms.call('pages.list'));
    if (gone) return;
    loading = false;
    const list = r.ok ? asPageList(r.data) : null;
    if (!list) loadError = T.loadFailed;
    else rows = list;
  }
  onMount(() => void load());

  async function open(slug: string) {
    if (opening) return;
    opening = slug;
    failure = '';
    const r = await safe(() => cms.call('pages.get', { slug }));
    if (gone) return;
    opening = '';
    const v = r.ok ? asPage(r.data) : null;
    if (!v) {
      failure = r.ok ? T.loadFailed : pageFailure(r).message;
      return;
    }
    view = v;
    draft = v.body;
    mine = null;
    conflict = null;
    done = null;
    unchangedNote = false;
    pics = [];
    lockNote = '';
    altText = '';
    picError = '';
    await tick();
  }

  function closeEditor() {
    view = null;
    draft = '';
    mine = null;
    pics = [];
    conflict = null;
    done = null;
    void load();
  }
  const back = () => (dirty ? (leaveAsk = true) : closeEditor());

  // ---------- the text box ----------
  const remember = () => {
    sel = ta?.selectionStart ?? 0;
  };
  function typed() {
    if (!ta || !view) return;
    const v = ta.value;
    if (v === draft) return; // nothing changed (a repeated event): keep the note on screen
    const why = lockedEdit(draft, v, view.body);
    if (why) {
      ta.value = draft;
      ta.setSelectionRange(sel, sel);
      lockNote = why;
      return;
    }
    lockNote = '';
    draft = v;
  }
  function sync() {
    if (ta && mirror) {
      mirror.scrollTop = ta.scrollTop;
      mirror.scrollLeft = ta.scrollLeft;
    }
  }

  // ---------- a picture ----------
  async function addPicture() {
    if (!view || picBusy) return;
    picError = '';
    if (!altText.trim()) {
      picError = T.pictureNeedAlt;
      return;
    }
    if (pics.length >= 2) {
      picError = T.pictureLimit;
      return;
    }
    let pick;
    try {
      pick = await cms.pickPhoto();
    } catch {
      picError = PICTURE_TEXT.unreadable;
      return;
    }
    if (!pick) return;
    if ('error' in pick) {
      picError = pick.error === 'too_big' ? PICTURE_TEXT.fileTooBig : pick.error === 'too_large_px' ? PICTURE_TEXT.tooManyPx : PICTURE_TEXT.notImage;
      return;
    }
    picBusy = true;
    try {
      const out = await toWebp(new Blob([pick.bytes as Uint8Array<ArrayBuffer>], { type: pick.type }), { kind: 'page' });
      if (gone) return;
      if (!isBanner(out.width, out.height)) {
        picError = T.pictureShape;
        return;
      }
      const bytes = new Uint8Array(await out.blob.arrayBuffer());
      const name = await pageImageName(view.slug, bytes);
      const url = await dataUrlOf(out.blob);
      pics = [...pics, { name, b64: toBase64(bytes), url }];
      const html = pageImageHtml(name, altText.trim(), out.width, out.height);
      const at = ta ? Math.min(ta.selectionStart ?? draft.length, draft.length) : draft.length;
      draft = `${draft.slice(0, at)}${html}${draft.slice(at)}`;
      altText = '';
    } catch (e) {
      picError = convertErrorOf(e);
    } finally {
      picBusy = false;
    }
  }

  // ---------- publishing ----------
  async function publish(reason: string) {
    if (!view || saving) return;
    saving = true;
    dialogError = '';
    const used = new Set(pagePicturesIn(draft));
    const body: Record<string, unknown> = { body: draft, rev: view.rev };
    if (reason) body.reason = reason;
    const send = pics.filter((p) => used.has(p.name)).map((p) => ({ name: p.name, bytes: p.b64 }));
    if (send.length) body.pictures = send;
    const slug = view.slug;
    const r = await safe(() => cms.call('pages.put', { slug }, body));
    if (gone) return;
    saving = false;
    if (!r.ok) {
      const f = pageFailure(r);
      if (f.kind === 'conflict') {
        dialogOpen = false;
        conflict = f;
        return;
      }
      dialogError = f.kind === 'invalid' ? `${f.message} ${f.errors.join(' ')}` : f.message;
      return;
    }
    dialogOpen = false;
    const d = r.data as { state?: string; commit?: string };
    if (d?.state === 'published' && typeof d.commit === 'string') {
      done = { commit: d.commit, title: view.title, slug };
      const v = view;
      view = { ...v, body: draft }; // what is live once the build is done; the next open reads the real rev
      pics = [];
    } else unchangedNote = true;
  }

  function takeLive() {
    if (conflict?.kind !== 'conflict' || !view) return;
    mine = draft;
    view = { ...view, body: conflict.live.body, rev: conflict.live.rev };
    draft = conflict.live.body;
    conflict = null;
  }
  function putBack() {
    if (mine === null) return;
    draft = mine;
    mine = null;
  }
</script>

<div class="pages-page">
  <PageHeader title={T.title} subtitle={T.subtitle} />

  {#if !view}
    {#if loading}
      <p class="line" role="status"><Loader label="Loading pages" size="sm" inline /></p>
    {:else if loadError}
      <div class="fail" role="alert">
        <p class="line err">{loadError}</p>
        <div><Button variant="secondary" icon="refresh-cw" onclick={() => load()}>{T.retry}</Button></div>
      </div>
    {:else}
      {#if failure}<p class="form-error" role="alert">{failure}</p>{/if}
      {#each groups as g (g.tier)}
        <section class="card" aria-labelledby="pg-{g.tier}" data-testid="pages-{g.tier}">
          <h2 id="pg-{g.tier}">{T.groups[g.tier]}</h2>
          <p class="hint">{T.groupNotes[g.tier]}</p>
          <ul class="list">
            {#each g.rows as p (p.slug)}
              <li class="row" data-testid="page-row-{p.slug}">
                <div class="what">
                  <strong>{p.title}</strong>
                  <span class="muted">/{p.slug}/</span>
                  {#if p.why}<span class="why" data-testid="page-why-{p.slug}">{p.why}</span>{/if}
                </div>
                {#if p.tier !== 'status'}
                  <Button variant="secondary" size="sm" disabled={opening !== ''} onclick={() => open(p.slug)} data-testid="page-open-{p.slug}"
                    aria-label="{p.canEdit ? T.open : T.view} {p.title}">{p.canEdit ? T.open : T.view}</Button>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    {/if}
  {:else}
    <div class="bar">
      <Button variant="ghost" icon="arrow-left" onclick={back} data-testid="page-back">{T.back}</Button>
      <h2 class="name" data-testid="page-name">{view.title}</h2>
      <span class="chip {view.tier}">{T.groups[view.tier]}</span>
    </div>

    {#if !view.canEdit}<p class="notice" role="status" data-testid="page-readonly">{view.why ?? T.readOnly}</p>{/if}

    {#if conflict && conflict.kind === 'conflict'}
      <div class="notice danger" role="alert" data-testid="page-conflict">
        <p class="form-error">{conflict.message}</p>
        <div><Button variant="secondary" icon="refresh-cw" onclick={takeLive} data-testid="page-use-live">{T.useLive}</Button></div>
      </div>
    {/if}
    {#if mine !== null}
      <div class="notice" role="status" data-testid="page-mine">
        <p>The text on screen is the new live version. Your own text is kept.</p>
        <div><Button variant="secondary" onclick={putBack} data-testid="page-put-back">{T.putBack}</Button></div>
      </div>
    {/if}

    <div class="editor" class:single={!showPreview}>
      <section class="pane" aria-labelledby="pg-text">
        <div class="pane-head">
          <h3 id="pg-text">{T.edit}</h3>
          <span class="muted" role="status">{dirty ? T.changes(changed) : T.noChanges} · {[...draft].length.toLocaleString('en-US')} characters</span>
        </div>
        <div class="box" class:ro={!view.canEdit}>
          <pre class="mirror" bind:this={mirror} aria-hidden="true">{@html highlightHtml(draft)}</pre>
          <textarea
            bind:this={ta}
            class="text"
            value={draft}
            readonly={!view.canEdit}
            spellcheck="true"
            aria-label="Text of {view.title}"
            aria-describedby="pg-token-help pg-lock"
            data-testid="page-text"
            onbeforeinput={remember}
            onselect={remember}
            onclick={remember}
            onkeyup={remember}
            oninput={typed}
            onscroll={sync}
          ></textarea>
        </div>
        <p class="hint" id="pg-token-help">{T.tokenHelp}</p>
        <p class="lock" id="pg-lock" role="status" data-testid="page-lock">{lockNote}</p>
      </section>

      {#if showPreview}
        <section class="pane" aria-labelledby="pg-prev">
          <div class="pane-head">
            <h3 id="pg-prev">{T.preview}</h3>
            <div class="seg" role="group" aria-label="Preview colours">
              <button type="button" aria-pressed={!dark} onclick={() => (dark = false)}>Light</button>
              <button type="button" aria-pressed={dark} onclick={() => (dark = true)}>Dark</button>
            </div>
            <div class="seg" role="group" aria-label="Preview width">
              <button type="button" aria-pressed={!phone} onclick={() => (phone = false)}>Desktop</button>
              <button type="button" aria-pressed={phone} onclick={() => (phone = true)}>Phone</button>
            </div>
          </div>
          <div class="stage" class:phone>
            <iframe title="Preview of {view.title}" sandbox={PREVIEW_SANDBOX} srcdoc={previewHtml} referrerpolicy="no-referrer" data-testid="page-preview"></iframe>
          </div>
        </section>
      {/if}
    </div>

    <section class="card checks" aria-labelledby="pg-checks" data-testid="page-checks">
      <h3 id="pg-checks">{checks.length === 0 ? T.checksOk : T.checksBad(checks.length)}</h3>
      {#if checks.length}
        <ul class="issues">
          {#each checks as c (c.message)}<li class="issue" data-rule={c.rule}>{c.message}</li>{/each}
        </ul>
      {/if}
    </section>

    {#if view.canEdit}
      <section class="card" aria-labelledby="pg-pic">
        <h3 id="pg-pic">{T.pictureAdd}</h3>
        <p class="hint">The picture becomes a WebP of at most 250 KB and goes in at the cursor.</p>
        <div class="field">
          <label for="pg-alt">{T.pictureAlt}</label>
          <input id="pg-alt" type="text" bind:value={altText} maxlength="200" data-testid="page-alt" />
        </div>
        <div class="row-actions">
          <Button variant="secondary" icon="image" disabled={picBusy || pics.length >= 2} onclick={addPicture} data-testid="page-pick">{picBusy ? 'Making the picture…' : 'Choose a picture'}</Button>
        </div>
        {#if picError}<p class="field-error" role="alert">{picError}</p>{/if}
        {#if pics.length}<p class="muted">{pics.length} new {pics.length === 1 ? 'picture' : 'pictures'} will be sent with the text.</p>{/if}
      </section>

      <div class="actions">
        <Button variant="primary" icon="circle-check" disabled={!canPublish} onclick={() => { dialogError = ''; dialogOpen = true; }} data-testid="page-publish"
          aria-describedby={checks.length ? 'pg-checks' : undefined}>{T.publish}</Button>
        <Button variant="ghost" onclick={() => (showPreview = !showPreview)} aria-pressed={showPreview}>{showPreview ? 'Hide the preview' : 'Show the preview'}</Button>
      </div>
      {#if unchangedNote}<p class="status" role="status">{T.unchanged}</p>{/if}
    {/if}

    {#if done}
      {#key done.commit}
        <BuildStatus kind="page" commit={done.commit} title={done.title} url={`${SITE_ORIGIN}/${done.slug}/`} />
      {/key}
    {/if}
  {/if}
</div>

{#if dialogOpen && view}
  <PageDialog title={view.title} tier={view.tier} live={view.body} {draft} busy={saving} error={dialogError} onPublish={publish} onCancel={() => { if (!saving) dialogOpen = false; }} />
{/if}
{#if leaveAsk}
  <ConfirmDialog title="Leave this page?" text="Your changes to the text have not been published. They will be lost." confirmLabel="Leave" onConfirm={() => { leaveAsk = false; closeEditor(); }} onCancel={() => (leaveAsk = false)} />
{/if}

<style>
  .pages-page { display: grid; gap: 1.25rem; max-width: 80rem; }
  .pages-page > :global(.ph) { margin-bottom: 0; }
  .card h2, .card h3 { margin: 0 0 0.5rem; font-size: 1.0625rem; }
  .list { list-style: none; margin: 0.75rem 0 0; padding: 0; display: grid; gap: 0.5rem; }
  .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.75rem 0.75rem; border: 1px solid var(--t-border); border-radius: var(--radius-sm); background: var(--t-surface-strong); }
  .what { display: grid; gap: 0.125rem; min-width: 0; flex: 1 1 18rem; }
  .why { font-size: 0.875rem; color: var(--t-text-muted); }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
  .name { margin: 0; font-size: 1.25rem; }
  .chip { padding: 0.125rem 0.5rem; border-radius: 6px; font-size: 0.75rem; font-weight: 500; border: 1px solid var(--t-border); color: var(--t-text); }
  .notice { display: grid; gap: 0.5rem; padding: 0.75rem 1rem; border-radius: var(--radius-sm); border: 1px solid var(--t-border); background: var(--t-surface-strong); color: var(--t-text); }
  .notice p { margin: 0; }
  .notice.danger { border-left: 4px solid var(--t-danger); }
  .editor { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1rem; align-items: start; }
  .editor.single { grid-template-columns: minmax(0, 1fr); }
  @media (max-width: 70rem) { .editor { grid-template-columns: minmax(0, 1fr); } }
  .pane { display: grid; gap: 0.5rem; min-width: 0; }
  .pane-head { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  .pane-head h3 { margin: 0; font-size: 1rem; margin-right: auto; }
  .box { position: relative; height: 34rem; border-radius: var(--radius-sm); background: var(--t-surface-strong); overflow: hidden; }
  .mirror, .text {
    position: absolute; inset: 0; margin: 0; padding: 0.75rem 1rem; border: 1px solid transparent; border-radius: var(--radius-sm); box-sizing: border-box; width: 100%; height: 100%;
    font: 0.8125rem/1.55 ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; letter-spacing: 0; tab-size: 2;
    white-space: pre-wrap; overflow-wrap: anywhere; word-break: normal; overflow: auto;
  }
  .mirror { color: var(--t-text); pointer-events: none; }
  .mirror :global(mark.tok) { color: var(--t-text); background: color-mix(in srgb, var(--t-accent-fill, #2f5bd8) 28%, transparent); border-radius: 4px; box-shadow: 0 0 0 1px color-mix(in srgb, var(--t-accent-fill, #2f5bd8) 55%, transparent); }
  .text { background: transparent; border-color: var(--line); color: transparent; caret-color: var(--t-text); resize: none; outline: none; }
  .text::selection { background: color-mix(in srgb, var(--t-accent-fill, #2f5bd8) 35%, transparent); }
  .text:focus-visible { outline: 2px solid var(--text); outline-offset: 0; border-color: var(--text); }
  .box.ro .text { cursor: default; }
  .lock { margin: 0; min-height: 1.25rem; font-weight: 500; color: var(--t-danger); }
  .seg { display: inline-flex; border: 1px solid var(--t-border); border-radius: var(--radius-sm); overflow: hidden; }
  .seg button { font: inherit; font-size: 0.8125rem; padding: 0.25rem 0.75rem; border: 0; background: transparent; color: var(--t-text); cursor: pointer; }
  .seg button[aria-pressed='true'] { background: var(--t-accent-fill); color: var(--t-accent-text); }
  .stage { height: 34rem; border: 1px solid var(--t-border); border-radius: var(--radius-sm); overflow: hidden; background: var(--t-surface-strong); display: grid; justify-items: center; }
  .stage iframe { width: 100%; height: 100%; border: 0; background: #fff; }
  .stage.phone iframe { width: 24rem; max-width: 100%; }
  .issues { margin: 0.5rem 0 0; padding-left: 1.25rem; display: grid; gap: 0.25rem; color: var(--t-danger); }
  .issue { font-weight: 500; }
  .row-actions, .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .status { margin: 0; }
</style>
