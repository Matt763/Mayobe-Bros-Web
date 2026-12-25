<script lang="ts">
  // Posts: every live post and every draft this person may see (GET /v1/posts), with filter pills (all, published,
  // drafts, mine), a search, and category and label filters. Results and past-papers posts are read-only rows (a lock
  // and the reason). A row opens the editor (its open draft, or a new draft of the live post); "New post" opens an empty
  // editor, and the server draft is made only at the first change (a new post left untouched leaves nothing behind).
  // Owner and admin also get Unpublish and Delete on published rows, in the row's More menu (a question naming the post
  // first), then the site's build (BuildStatus) until the change is live. Row height (comfortable or compact) is
  // remembered on this computer (mb-admin-density).
  // The first website's list also has a box on every published row and one for all rows shown (owner and admin): the bar that
  // then appears unpublishes or deletes the selected posts, one after another (lib/bulk.ts), after one question.
  import { onMount, onDestroy, tick } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { me, posts, postRows, postsState, postRequest, postsBack, statsPostRequest, openPage } from '../lib/stores';
  import { canSeeStats } from '../lib/statsPosts';
  import { eatDay } from '../lib/stats';
  import { get } from 'svelte/store';
  import {
    asSite, asDraft, filterPosts, today, statusChip, readOnlyReason, loadDensity, saveDensity,
    STATUS_TEXT, STATUS_HINT, type PostRow, type Site, type Show, type Density,
  } from '../lib/posts';
  import Editor from './Editor.svelte';
  import WildlifeEditor from './WildlifeEditor.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
import UnpublishDialog from './UnpublishDialog.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import SharePack from '../components/editor/SharePack.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Chip from '../ui/Chip.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { IconName } from '../ui/icons';
  import { PUBLISH_TEXT, asPublished, removeProblem, unpublishBody, type UnpublishMode } from '../lib/publish';
  import Loader from '../ui/Loader.svelte';
  import { reveal, riseOnce } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';
  import { siteNow } from '../lib/sites';
  import { featuredSlugs } from '../lib/wildSite';
  import { runBulk, bulkSummary, leftSelected, allState, toggleAll, BULK_TEXT, type BulkKind } from '../lib/bulk';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  const PAGE = 50;
  // the app's one post list (lib/postsStore.ts): asked again whenever this screen opens or an editor closes
  const rows = $derived($postRows);
  let site = $state<Site | null>(null);
  let loading = $state(true);
  // the logo loader keeps its minimum time (held), then the rows rise in once: only right after a load, not when a
  // filter brings the table back
  const listWait = waitFlag();
  const listShown = listWait.shown;
  $effect.pre(() => listWait.set(loading));
  const rise = riseOnce(); // the rows rise once right after a first load, not when a filter brings them back
  let loadError = $state('');
  let actionError = $state('');
  let busy = $state(false);
  let openId = $state<string | null>(null);
  // a published post opened for editing: it has no draft until the editor makes one at the first change
  let openLiveSlug = $state<string | null>(null);
  // "New post": the editor with no draft yet (made at the first change)
  let fresh = $state<Record<string, unknown> | null>(null);

  let show = $state<Show>('all');
  let q = $state('');
  let category = $state('');
  let label = $state('');
  let limit = $state(PAGE);
  let density = $state<Density>(loadDensity(typeof localStorage === 'undefined' ? undefined : localStorage));

  // A "wildlife" website: the posts its home page features (its settings' "Featured species") carry a chip and have a filter
  // of their own. Asked once, and only for someone the server offers the settings to; when it cannot be read, neither shows.
  const here = siteNow();
  let featured = $state<Set<string> | null>(null);
  let onlyFeatured = $state(false);
  onMount(() => {
    if (here?.kind !== 'wildlife' || !here.features.includes('settings')) return;
    void safe(() => cms.call('site.get')).then((r) => {
      featured = r.ok ? featuredSlugs(r.data) : null;
    });
  });

  const SHOWS: { id: Show; label: string; icon: IconName }[] = [
    { id: 'all', label: 'All', icon: 'file-text' },
    { id: 'published', label: 'Published', icon: 'circle-check' },
    { id: 'drafts', label: 'Drafts', icon: 'file-pen' },
    { id: 'mine', label: 'Mine', icon: 'circle-user' },
  ];

  const myName = $derived($me?.profile?.name ?? $me?.name ?? '');
  // a website of another kind (lib/sites.ts) has its own editor; what the server does not offer for it yet (stats, the share
  // pack, unpublish and delete) is not shown
  const wild = $derived(site?.kind === 'wildlife');
  const canRemove = $derived($me?.role === 'owner' || $me?.role === 'admin');

  /** "Stats" on a published row: that post's own numbers on the Stats screen (owner and admin on any post, a publisher
   * only on their own; the server refuses the rest). */
  function openStats(r: PostRow) {
    statsPostRequest.set(r.slug);
    openPage('stats');
  }

  function setDensity(d: Density) {
    density = d;
    saveDensity(typeof localStorage === 'undefined' ? undefined : localStorage, d);
  }

  function setShow(s: Show) {
    show = s;
    clearSelection();
    onlyFeatured = false;
    limit = PAGE;
  }
  function showFeatured() {
    clearSelection();
    show = 'all';
    onlyFeatured = true;
    limit = PAGE;
  }

  // ---------- the row's More menu ----------
  let menuFor = $state<string | null>(null);
  let menuPos = $state({ top: 0, right: 0 });
  const rowKey = (r: PostRow) => r.slug + (r.draftId ?? '');
  const triggerId = (r: PostRow) => `more-${rowKey(r).replace(/[^a-z0-9-]/gi, '-')}`;

  async function toggleMenu(r: PostRow, e: MouseEvent) {
    const key = rowKey(r);
    if (menuFor === key) return closeMenu(true);
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menuPos = { top: Math.round(b.bottom + 4), right: Math.round(window.innerWidth - b.right) };
    menuFor = key;
    await tick();
    // near the foot of the window it opens upwards, so Delete is never below the edge
    const h = document.getElementById('post-menu')?.offsetHeight ?? 0;
    if (b.bottom + 4 + h > window.innerHeight) menuPos = { ...menuPos, top: Math.max(4, Math.round(b.top - 4 - h)) };
    await tick();
    document.querySelector<HTMLElement>('#post-menu button')?.focus({ preventScroll: true });
  }

  function closeMenu(focusTrigger = false) {
    const key = menuFor;
    menuFor = null;
    if (focusTrigger && key) {
      const r = rows.find((x) => rowKey(x) === key);
      if (r) document.getElementById(triggerId(r))?.focus();
    }
  }

  function menuKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
      return;
    }
    const items = [...document.querySelectorAll<HTMLElement>('#post-menu button')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    // Tab keeps the page's order, as if the buttons sat right after More: out of the last one it goes on to what follows
    // More (focus moves to More first, then the browser's own Tab step runs from there); Shift+Tab out of the first one
    // lands on More itself.
    if (e.key === 'Tab') {
      if (e.shiftKey && i === 0) {
        e.preventDefault();
        closeMenu(true);
      } else if (!e.shiftKey && i === items.length - 1) closeMenu(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  }

  function onWindowPointer(e: PointerEvent) {
    if (!menuFor) return;
    const t = e.target as HTMLElement;
    if (t.closest('#post-menu') || t.closest('[data-more]')) return;
    closeMenu();
  }

  function menuFocusOut(e: FocusEvent) {
    const next = e.relatedTarget as HTMLElement | null;
    if (next && (next.closest('#post-menu') || next.closest('[data-more]'))) return;
    if (next) closeMenu();
  }

  /** From the menu: focus goes back to the row's More button first, so the question returns there when it closes. */
  async function askFromMenu(kind: Kind, r: PostRow) {
    closeMenu(true);
    await tick();
    asking = { kind, row: r };
  }

  // ---------- unpublish and delete ----------
  type Kind = 'unpublish' | 'delete';
  let asking = $state<{ kind: Kind; row: PostRow } | null>(null);
  let removed = $state<{ kind: Kind; commit: string; title: string } | null>(null);

  async function remove(kind: Kind, row: PostRow, how: { mode: UnpublishMode; note: string } = { mode: 'removed', note: '' }) {
    asking = null;
    if (busy) return;
    busy = true;
    actionError = '';
    const r = await safe(() => (kind === 'unpublish' ? cms.call('posts.unpublish', { slug: row.slug }, unpublishBody(how.mode, how.note)) : cms.call('posts.delete', { slug: row.slug }, {})));
    busy = false;
    const done = r.ok ? asPublished(r.data) : null;
    if (done) {
      removed = { kind, commit: done.commit, title: row.title || row.slug };
      await tick();
      document.getElementById('bs-title')?.focus();
    } else {
      actionError = removeProblem(r.ok ? '' : r.error);
    }
  }

  async function backFromBuild() {
    removed = null;
    await load();
    await focusHeading();
  }
  const labels = $derived(site?.categories.find((c) => c.slug === category)?.labels ?? []);
  const listed = $derived(filterPosts(rows, { show, q, category, label, density }, myName, $me?.role === 'publisher'));
  const shown = $derived(onlyFeatured && featured ? listed.filter((r) => featured!.has(r.slug)) : listed);
  const catName = (slug: string | null) => site?.categories.find((c) => c.slug === slug)?.name ?? slug ?? '';
  const labelName = (cat: string | null, slug: string | null) =>
    site?.categories.find((c) => c.slug === cat)?.labels?.find((l) => l.slug === slug)?.name ?? slug ?? '';

  // ---------- several posts at once (the first website; owner and admin) ----------
  let selected = $state<Set<string>>(new Set());
  let bulkAsk = $state<BulkKind | null>(null);
  let bulkRun = $state<{ kind: BulkKind; at: number; total: number } | null>(null);
  let bulkSaid = $state<{ ok: boolean; lines: string[] } | null>(null);
  let left = false;
  onDestroy(() => {
    left = true;
  });
  const canBulk = $derived(canRemove && !wild);
  const selectable = (r: PostRow) => r.status !== 'draft' && !r.readOnly;
  /** The posts shown now that can be selected, and those of them that are. */
  const pickable = $derived(canBulk ? shown.slice(0, limit).filter(selectable) : []);
  const picked = $derived(pickable.filter((r) => selected.has(r.slug)));
  const headBox = $derived(allState(pickable.map((r) => r.slug), selected));
  function clearSelection() {
    if (selected.size) selected = new Set();
  }
  function togglePick(r: PostRow) {
    const next = new Set(selected);
    if (!next.delete(r.slug)) next.add(r.slug);
    selected = next;
    bulkSaid = null;
  }
  function narrowed() {
    limit = PAGE;
    clearSelection(); // a post that is no longer on show is never acted on
  }

  async function bulk(kind: BulkKind, how: { mode: UnpublishMode; note: string } = { mode: 'removed', note: '' }) {
    bulkAsk = null;
    const list = $state.snapshot(picked) as PostRow[];
    if (busy || !list.length) return;
    busy = true;
    actionError = '';
    bulkSaid = null;
    bulkRun = { kind, at: 0, total: list.length };
    const result = await runBulk(
      list,
      (row) => safe(() => (kind === 'unpublish' ? cms.call('posts.unpublish', { slug: row.slug }, unpublishBody(how.mode, how.note)) : cms.call('posts.delete', { slug: row.slug }, {}))),
      (at, total) => (bulkRun = { kind, at, total }),
      () => !left,
    );
    if (left) return;
    selected = leftSelected(selected, result.done.map((r) => r.slug));
    bulkSaid = bulkSummary(kind, result, (r) => r.title || r.slug);
    if (result.done.length) bulkSaid.lines.push(BULK_TEXT.building);
    await load();
    bulkRun = null;
    busy = false;
    await tick();
    document.getElementById('bulk-said')?.focus({ preventScroll: true });
  }


  async function load() {
    // a refresh with the list already there (back from the editor or from a delete) keeps it: no loader, no rise;
    // the loader is only for a first load (no rows yet, or the site's categories not read yet)
    const first = !site || !get(postRows).length;
    if (first) loading = true;
    loadError = '';
    const [, s] = await Promise.all([posts.load({ force: true }), safe(() => cms.call('site'))]);
    loading = false;
    if (first) rise.arm();
    if (get(postsState) !== 'ready' || !s.ok) {
      loadError = 'Posts could not be loaded. Check the connection and try again.';
      return;
    }
    site = asSite(s.data);
  }

  onMount(() => {
    void load();
  });

  // the menu's Posts brings the list back from here
  $effect(() => {
    postsBack.set(openId || openLiveSlug || fresh ? closeEditor : removed ? backFromBuild : null);
    return () => postsBack.set(null);
  });

  // The Ctrl+K palette asks for a post (or a new one). The shell has already saved an open editor (or the person chose to
  // leave it), so the editor shown now closes first and the one asked for opens.
  $effect(() => {
    const req = $postRequest;
    if (!req) return;
    postRequest.set(null);
    void take(req);
  });

  async function take(req: NonNullable<typeof $postRequest>) {
    if (openId || openLiveSlug || fresh || removed) {
      openId = null;
      openLiveSlug = null;
      fresh = null;
      removed = null;
      await tick();
    }
    if (req.kind === 'new') await newPost();
    else await open(req.row);
  }

  async function focusHeading() {
    await tick();
    document.querySelector<HTMLElement>('.page h1')?.focus({ preventScroll: true });
  }

  async function open(row: PostRow) {
    if (busy || row.readOnly) return;
    actionError = '';
    if (row.draftId) {
      openId = row.draftId;
      return focusHeading();
    }
    // a published post opens WITHOUT making a draft: the editor makes one at the first change, so opening a post and
    // leaving it leaves it exactly as it was (it used to show as "changed" and block other people)
    openLiveSlug = row.slug;
    await focusHeading();
  }

  async function newPost() {
    if (busy) return;
    actionError = '';
    fresh = myName ? { author: myName } : {};
    await focusHeading();
  }

  async function closeEditor() {
    openId = null;
    openLiveSlug = null;
    fresh = null;
    await load();
    if (openId === null && openLiveSlug === null && fresh === null) await focusHeading(); // another post is open by now: its text keeps the cursor
  }

  // ---------- share pack (Plan 1b Task 8) ----------
  // a published row's share pack in a dialog. One rule: the title and the excerpt both come from the LIVE post (GET
  // /v1/posts/:slug, the route the editor already reads), never from an open draft, so the text matches the page
  // readers see. (The row's title may be a draft's; the rows carry no excerpt.)
  let sharing = $state<{ row: PostRow; title: string; excerpt: string | null; failed: boolean } | null>(null);
  let shareDlg: Dialog | undefined = $state();
  // its loader keeps its minimum time too (pre effects run at once: this one must come after `sharing`)
  const shareWait = waitFlag();
  const shareShown = shareWait.shown;
  $effect.pre(() => shareWait.set(!!sharing && !sharing.failed && sharing.excerpt === null));
  let shareAsk = 0;

  async function openShare(row: PostRow) {
    sharing = { row, title: '', excerpt: null, failed: false };
    await readExcerpt(row);
  }

  async function readExcerpt(row: PostRow) {
    if (!sharing || rowKey(sharing.row) !== rowKey(row)) return; // $state proxies the row: compare keys, not objects
    const ask = ++shareAsk;
    sharing = { row, title: '', excerpt: null, failed: false };
    const r = await safe(() => cms.call('posts.get', { slug: row.slug }));
    if (ask !== shareAsk || !sharing || rowKey(sharing.row) !== rowKey(row)) return; // closed, asked again, or another row meanwhile
    const live = r.ok ? (r.data as { live?: { data?: Record<string, unknown> } } | null)?.live : null;
    if (!live?.data) {
      sharing = { row, title: '', excerpt: null, failed: true };
      return;
    }
    const title = typeof live.data.title === 'string' && live.data.title.trim() ? live.data.title : row.title || row.slug;
    sharing = { row, title, excerpt: typeof live.data.excerpt === 'string' ? live.data.excerpt : '', failed: false };
  }

  const menuRow = $derived(menuFor ? rows.find((r) => rowKey(r) === menuFor) ?? null : null);
  const nameOf = (r: PostRow) => r.title || r.slug;
</script>

<svelte:window onpointerdown={onWindowPointer} onresize={() => closeMenu()} onscroll={() => closeMenu()} />

{#if asking?.kind === 'unpublish' && wild}
  <ConfirmDialog title={PUBLISH_TEXT.unpublishTitle(asking.row.title || asking.row.slug)} text={PUBLISH_TEXT.wildUnpublishText} confirmLabel={PUBLISH_TEXT.unpublishConfirm}
    onConfirm={() => asking && remove('unpublish', asking.row)} onCancel={() => (asking = null)} />
{:else if asking?.kind === 'unpublish'}
  <UnpublishDialog title={PUBLISH_TEXT.unpublishTitle(asking.row.title || asking.row.slug)}
    onConfirm={(mode, note) => asking && remove('unpublish', asking.row, { mode, note })} onCancel={() => (asking = null)} />
{:else if asking}
  <ConfirmDialog title={PUBLISH_TEXT.deleteTitle(asking.row.title || asking.row.slug)} text={wild ? PUBLISH_TEXT.wildDeleteText : PUBLISH_TEXT.deleteText} confirmLabel="Delete"
    onConfirm={() => asking && remove(asking.kind, asking.row)} onCancel={() => (asking = null)} />
{/if}

{#if bulkAsk === 'unpublish'}
  <UnpublishDialog title={BULK_TEXT.unpublishTitle(picked.length)} text={BULK_TEXT.unpublishText(picked.length) + BULK_TEXT.budget(picked.length)}
    onConfirm={(mode, note) => bulk('unpublish', { mode, note })} onCancel={() => (bulkAsk = null)} />
{:else if bulkAsk === 'delete'}
  <ConfirmDialog title={BULK_TEXT.deleteTitle(picked.length)} text={BULK_TEXT.deleteText(picked.length) + BULK_TEXT.budget(picked.length)} confirmLabel={BULK_TEXT.delete}
    onConfirm={() => bulk('delete')} onCancel={() => (bulkAsk = null)} />
{/if}

{#if sharing}
  <Dialog bind:this={shareDlg} title="Share pack" class="share-dialog" onCancel={() => (sharing = null)}>
    <p class="share-of">{sharing.title || nameOf(sharing.row)}</p>
    {#if sharing.failed}
      <p class="form-error" role="alert">The post could not be read.</p>
      <Button variant="secondary" icon="refresh-cw" onclick={() => sharing && readExcerpt(sharing.row)}>Try again</Button>
    {:else if sharing.excerpt === null || $shareShown}
      <Loader label="Loading the post" size="sm" inline shown={$shareShown} />
    {:else if sharing.row.url}
      <SharePack idPrefix="sp-row" note="Uses the title and excerpt of the live page."
        post={{ title: sharing.title, excerpt: sharing.excerpt, url: sharing.row.url, slug: sharing.row.slug }} />
    {/if}
    {#snippet actions()}<Button variant="secondary" onclick={() => { shareDlg?.close(); sharing = null; }}>Close</Button>{/snippet}
  </Dialog>
{/if}

{#if removed}
  <div class="content">
    <PageHeader title="Posts">
      {#snippet actions()}<Button variant="secondary" onclick={backFromBuild}>All posts</Button>{/snippet}
    </PageHeader>
    <BuildStatus commit={removed.commit} title={removed.title} kind={removed.kind} />
  </div>
{:else if (openId || openLiveSlug || fresh) && site}
  {#if wild}
    <WildlifeEditor draftId={openId} liveSlug={openLiveSlug} {site} onClose={closeEditor} />
  {:else}
    <Editor draftId={openId} liveSlug={openLiveSlug} fresh={fresh ?? {}} {site} posts={rows} onClose={closeEditor} />
  {/if}
{:else}
  <div class="content" id="posts">
    <PageHeader title="Posts">
      {#snippet actions()}
        <Button variant="primary" icon="plus" onclick={newPost} disabled={busy || !site}>New post</Button>
      {/snippet}
    </PageHeader>

    {#if actionError}<p class="form-error" role="alert">{actionError}</p>{/if}
    {#if bulkSaid}
      <div class="bulk-said" class:warn={!bulkSaid.ok} id="bulk-said" tabindex="-1" role="status" data-testid="bulk-said">
        <Icon name={bulkSaid.ok ? 'circle-check' : 'circle-alert'} size={18} />
        <div class="bulk-lines">{#each bulkSaid.lines as line, n (n)}<p>{line}</p>{/each}</div>
        <Button size="sm" variant="ghost" icon="x" aria-label="Close this note" onclick={() => (bulkSaid = null)} />
      </div>
    {/if}

    <div class="tools card" role="search" aria-label="Filter posts">
      <div class="pills" role="group" aria-label="Show">
        {#each SHOWS as s (s.id)}
          <button type="button" class="pill" aria-pressed={show === s.id && !onlyFeatured} onclick={() => setShow(s.id)}>
            <Icon name={s.icon} size={16} />{s.label}
          </button>
        {/each}
        {#if featured}
          <button type="button" class="pill" aria-pressed={onlyFeatured} onclick={showFeatured} data-testid="posts-featured"><Icon name="crown" size={16} />Featured</button>
        {/if}
      </div>
      <div class="search">
        <label for="pf-q" class="visually-hidden">Search posts</label>
        <Icon name="search" size={16} class="search-icon" />
        <input id="pf-q" type="search" placeholder="Search by title or slug" bind:value={q} oninput={narrowed} autocomplete="off" />
      </div>
      <div class="selects">
        <label for="pf-cat" class="visually-hidden">Category</label>
        <select id="pf-cat" bind:value={category} onchange={() => { label = ''; narrowed(); }}>
          <option value="">All categories</option>
          {#each site?.categories ?? [] as c (c.slug)}<option value={c.slug}>{c.name}</option>{/each}
        </select>
        <label for="pf-label" class="visually-hidden">Label</label>
        <select id="pf-label" bind:value={label} disabled={!labels.length} onchange={narrowed}>
          <option value="">All labels</option>
          {#each labels as l (l.slug)}<option value={l.slug}>{l.name}</option>{/each}
        </select>
      </div>
    </div>

    {#if loading || ($listShown && !loadError)}
      <Loader label="Loading posts" shown={$listShown} />
    {:else if loadError}
      <p class="form-error" role="alert">{loadError}</p>
      <div class="again"><Button variant="secondary" icon="refresh-cw" onclick={load}>Try again</Button></div>
    {:else}
      <div class="listbar">
        <p class="muted count" role="status">{shown.length === 1 ? '1 post' : `${shown.length} posts`}</p>
        <div class="density" role="group" aria-label="Row height">
          <button type="button" class="dens" aria-pressed={density === 'comfortable'} aria-label="Comfortable rows" title="Comfortable rows"
            onclick={() => setDensity('comfortable')}><Icon name="rows-2" size={16} /></button>
          <button type="button" class="dens" aria-pressed={density === 'compact'} aria-label="Compact rows" title="Compact rows"
            onclick={() => setDensity('compact')}><Icon name="rows-3" size={16} /></button>
        </div>
      </div>
      {#if shown.length === 0}
        <p class="none">No posts match.</p>
      {:else}
        <div class="card list">
          <table class="table" class:compact={density === 'compact'} aria-label="Posts">
            <thead>
              <tr>
                {#if canBulk}
                  <th scope="col" class="pick-h">
                    <input type="checkbox" class="pick" aria-label={BULK_TEXT.selectAll} checked={headBox === 'all'} indeterminate={headBox === 'some'} disabled={busy || pickable.length === 0}
                      onchange={() => { selected = toggleAll(pickable.map((r) => r.slug), selected); bulkSaid = null; }} data-testid="pick-all" />
                  </th>
                {/if}
                <th scope="col">Title</th><th scope="col">Status</th><th scope="col">Category</th><th scope="col">Author</th><th scope="col">Date</th>
                <th scope="col" class="acts-h"><span class="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody use:reveal={{ off: !rise.take() }}>
              {#each shown.slice(0, limit) as r (rowKey(r))}
                <tr class:ro-row={r.readOnly} class:picked={canBulk && selected.has(r.slug) && selectable(r)}>
                  {#if canBulk}
                    <td class="pick-cell">
                      {#if selectable(r)}
                        <input type="checkbox" class="pick" aria-label={BULK_TEXT.select(nameOf(r))} checked={selected.has(r.slug)} disabled={busy} onchange={() => togglePick(r)} data-testid="pick-row" />
                      {/if}
                    </td>
                  {/if}
                  <td class="t-cell">
                    {#if r.readOnly}
                      <span class="title">{nameOf(r)}</span>
                      <span class="ro"><Icon name="lock-keyhole" size={16} />Read only</span>
                      <span class="reason">{readOnlyReason(r)}</span>
                    {:else}
                      <button type="button" class="title t-btn" onclick={() => open(r)} disabled={busy}>{r.title || r.slug || 'Untitled post'}</button>
                    {/if}
                    <span class="slug">{r.slug}</span>
                  </td>
                  <td><span title={STATUS_HINT[r.status]}><Chip kind={statusChip(r)} text={STATUS_TEXT[r.status]} /></span>{#if featured?.has(r.slug)}<span class="feat" title="Featured on the home page" data-testid="row-featured"><Icon name="crown" size={14} />Featured</span>{/if}</td>
                  <td>{catName(r.category)}{#if r.label}<span class="sub">{labelName(r.category, r.label)}</span>{/if}</td>
                  <td class="who">{#if r.author}<span class="who-name" title={r.author}>{r.author}</span>{:else}<span aria-hidden="true">—</span><span class="visually-hidden"> Not listed</span>{/if}</td>
                  <!-- a draft never published has no date yet: its last save, said in words -->
                  <td class="nowrap">{#if r.status === 'draft' && r.updatedAt}{today(new Date(r.updatedAt))}<span class="sub">Draft saved</span>{:else}{r.date ?? ''}{/if}</td>
                  <td class="act-cell">
                    <div class="acts">
                      {#if !r.readOnly}
                        <Button variant="ghost" size="sm" icon="pen-line" disabled={busy} aria-label="Edit {nameOf(r)}" onclick={() => open(r)}>Edit</Button>
                      {/if}
                      {#if !wild && canSeeStats($me?.role, r, myName, eatDay(Date.now()))}
                        <button type="button" class="icon-btn" data-testid="row-stats" aria-label="Stats for {nameOf(r)}" title="Stats"
                          onclick={() => openStats(r)}><Icon name="chart-column" size={16} /></button>
                      {/if}
                      {#if !wild && !r.readOnly && r.status !== 'draft' && r.url}
                        <button type="button" class="icon-btn" aria-label="Share pack for {nameOf(r)}" title="Share pack" aria-haspopup="dialog"
                          onclick={() => openShare(r)}><Icon name="share-2" size={16} /></button>
                      {/if}
                      {#if r.status !== 'draft' && r.url}
                        <a class="icon-btn" href={r.url} target="_blank" rel="noopener noreferrer" aria-label="View {nameOf(r)} on the site" title="View live">
                          <Icon name="external-link" size={16} /></a>
                      {/if}
                      {#if canRemove && r.status !== 'draft' && !r.readOnly}
                        <button type="button" class="icon-btn" id={triggerId(r)} data-more aria-label="More actions for {nameOf(r)}" title="More"
                          aria-expanded={menuFor === rowKey(r)} aria-controls={menuFor === rowKey(r) ? 'post-menu' : undefined}
                          disabled={busy} onclick={(e) => toggleMenu(r, e)}><Icon name="ellipsis" size={18} /></button>
                      {/if}
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if shown.length > limit}
          <div class="more"><Button variant="secondary" onclick={() => (limit += PAGE)}>Show more</Button></div>
        {/if}
        {#if canBulk && (picked.length > 0 || bulkRun)}
          <div class="bulk" role="region" aria-label="Selected posts" data-testid="bulk-bar">
            {#if bulkRun}
              <span class="bulk-n" role="status" data-testid="bulk-progress"><Loader label="{BULK_TEXT.working(bulkRun.kind)} {BULK_TEXT.progress(Math.max(1, bulkRun.at), bulkRun.total)}" size="sm" inline /></span>
            {:else}
              <span class="bulk-n" role="status" data-testid="bulk-count">{BULK_TEXT.selected(picked.length)}</span>
              <span class="bulk-acts">
                <Button size="sm" variant="secondary" icon="eye-off" disabled={busy} onclick={() => (bulkAsk = 'unpublish')} data-testid="bulk-unpublish">{BULK_TEXT.unpublish}</Button>
                <Button size="sm" variant="secondary" icon="trash-2" disabled={busy} onclick={() => (bulkAsk = 'delete')} data-testid="bulk-delete">{BULK_TEXT.delete}</Button>
                <Button size="sm" variant="ghost" disabled={busy} onclick={clearSelection} data-testid="bulk-clear">{BULK_TEXT.clear}</Button>
              </span>
            {/if}
          </div>
        {/if}
      {/if}
    {/if}
  </div>
{/if}

{#if menuRow}
  <!-- a disclosure of two buttons (not an ARIA menu): Tab, the arrows and Escape all work -->
  <div id="post-menu" class="menu" style:top="{menuPos.top}px" style:right="{menuPos.right}px" role="group"
    aria-label="More actions for {nameOf(menuRow)}">
    <button type="button" class="mi" onkeydown={menuKey} onfocusout={menuFocusOut} aria-label="Unpublish {menuRow.title || menuRow.slug}" onclick={() => askFromMenu('unpublish', menuRow!)}>
      <Icon name="eye-off" size={16} />Unpublish</button>
    <button type="button" class="mi danger" onkeydown={menuKey} onfocusout={menuFocusOut} aria-label="Delete {menuRow.title || menuRow.slug}" onclick={() => askFromMenu('delete', menuRow!)}>
      <Icon name="trash-2" size={16} />Delete</button>
  </div>
{/if}

<style>
  .content { max-width: 75rem; container: posts / inline-size; }
  .tools {
    display: grid; grid-template-columns: auto minmax(12rem, 1fr) auto; align-items: center; gap: 0.75rem 1rem;
    padding: 1rem 1rem; margin-bottom: 1rem;
  }
  .pills { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .feat { display: inline-flex; align-items: center; gap: 0.25rem; margin-left: 0.375rem; padding: 0.125rem 0.5rem; border-radius: 6px; font-size: 0.8125rem; font-weight: 500; line-height: 1.4; white-space: nowrap; color: var(--t-warn); background: var(--t-warn-bg); }
  .pill {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0.25rem 0.75rem; font: inherit; font-size: 0.9rem;
    font-weight: 500; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .pill:hover { background: var(--t-accent-soft); }
  .pill[aria-pressed='true'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .search { position: relative; min-width: 0; }
  .search :global(.search-icon) { position: absolute; left: 0.75rem; top: 50%; transform: translateY(-50%); color: var(--t-text-muted); pointer-events: none; }
  .search input { padding-left: 2.25rem; }
  .selects { display: flex; gap: 0.5rem; }
  .selects select { min-width: 10rem; max-width: 14rem; }
  /* by the list's own width (the sidebar takes 256 px of a 1280 px window): look pass of Plan 1b Task 9 */
  @container posts (max-width: 62rem) {
    .tools { grid-template-columns: minmax(0, 1fr) auto; }
    .pills { grid-column: 1 / -1; }
  }
  .listbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 0.5rem; }
  .count { margin: 0; }
  .density { display: inline-flex; padding: 3px; gap: 2px; border: 1px solid var(--t-border); border-radius: var(--radius-sm); background: var(--t-surface-strong); }
  .dens {
    display: grid; place-items: center; width: 2rem; height: 1.85rem; border: 0; border-radius: var(--radius-sm); background: transparent;
    color: var(--t-text-muted); cursor: pointer;
  }
  .dens[aria-pressed='true'] { background: var(--t-accent-soft); color: var(--t-nav-active); }
  .none { color: var(--t-text); }
  /* a window too narrow for every column: the list scrolls sideways inside its card, the page itself never does */
  .list { padding: 0.25rem 0.5rem; overflow-x: auto; }
  .table tbody tr:hover td { background: color-mix(in srgb, var(--t-accent-soft) 60%, transparent); }
  .table.compact td { padding-top: 0.25rem; padding-bottom: 0.25rem; }
  .table.compact .slug, .table.compact .reason { display: none; }
  .t-cell { min-width: 14rem; }
  .title { font-weight: 500; text-align: left; color: var(--t-text); overflow-wrap: anywhere; }
  .t-btn { min-height: 1.5rem; padding: 0; font: inherit; font-weight: 500; background: none; border: 0; cursor: pointer; }
  .t-btn:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
  .t-btn:disabled { cursor: default; }
  .slug, .sub, .reason { display: block; font-size: 0.8125rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .ro {
    display: inline-flex; align-items: center; gap: 0.25rem; margin-left: 0.5rem; padding: 0.125rem 0.5rem; border-radius: 6px;
    font-size: 0.75rem; font-weight: 500; color: var(--t-text-muted); background: var(--t-surface-strong); border: 1px solid var(--t-hairline);
    vertical-align: 0.1em; white-space: nowrap;
  }
  .who { overflow-wrap: anywhere; max-width: 12rem; }
  /* a long name: two lines at most, the whole name in the tooltip (Review Focus 1) */
  .who-name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .acts-h { width: 1%; }
  /* not .actions: the global rule of that name is a flex row with a top margin, which broke the table cell */
  .act-cell { white-space: nowrap; text-align: right; }
  .acts { display: inline-flex; align-items: center; gap: 0.125rem; margin: -0.25rem 0; } /* the 2rem buttons line up with the title line */
  .icon-btn {
    display: inline-grid; place-items: center; width: 2rem; height: 2rem; border: 0; border-radius: var(--radius-sm); background: transparent;
    color: var(--t-text); cursor: pointer;
  }
  .icon-btn:hover:not(:disabled), .icon-btn[aria-expanded='true'] { background: var(--t-accent-soft); }
  .icon-btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .icon-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .more, .again { margin-top: 1rem; }
  /* several posts at once: a box per row, and the bar that stays at the foot of the window while posts are selected */
  .pick-h, .pick-cell { width: 1%; padding-right: 0; }
  .pick { display: block; width: 1.125rem; height: 1.125rem; margin: 0.1875rem 0 0; accent-color: var(--t-accent-fill); cursor: pointer; }
  .pick:disabled { cursor: not-allowed; }
  .table tbody tr.picked td { background: var(--t-selected); }
  .bulk {
    position: sticky; bottom: 1rem; z-index: 5; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem;
    width: fit-content; max-width: 100%; min-height: 3rem; margin: 1rem auto 0; padding: 0.5rem 0.625rem 0.5rem 1.125rem; border-radius: var(--radius);
    background: var(--t-surface-strong); border: 1px solid var(--t-border); box-shadow: var(--shadow-raised);
  }
  .bulk-n { font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .bulk-acts { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
  .bulk-said {
    display: flex; align-items: flex-start; gap: 0.625rem; margin: 0 0 1rem; padding: 0.75rem 0.75rem 0.75rem 1rem; border-radius: var(--radius-sm);
    color: var(--t-text); background: var(--t-ok-bg); border: 1px solid var(--t-hairline);
  }
  .bulk-said.warn { background: var(--t-warn-bg); }
  .bulk-said > :global(svg) { flex: none; margin-top: 0.125rem; color: var(--t-ok); }
  .bulk-said.warn > :global(svg) { color: var(--t-warn); }
  .bulk-lines { flex: 1 1 auto; display: grid; gap: 0.25rem; min-width: 0; overflow-wrap: anywhere; }
  .bulk-lines p { margin: 0; }
  .bulk-lines p:first-child { font-weight: 500; }
  :global(.ui-dialog.share-dialog) { width: min(34rem, calc(100vw - 2rem)); max-height: calc(100vh - 3rem); overflow-y: auto; }
  .share-of { margin: 0 0 0.75rem; font-weight: 500; color: var(--t-text); overflow-wrap: anywhere; }
  .menu {
    position: fixed; z-index: 60; display: grid; min-width: 11rem; padding: 0.25rem; border-radius: var(--radius);
    background: var(--t-surface-strong); border: 1px solid var(--t-border); box-shadow: var(--t-shadow-lg);
  }
  .menu:focus { outline: none; }
  .mi {
    display: flex; align-items: center; gap: 0.5rem; width: 100%; padding: 0.5rem 0.75rem; font: inherit; font-weight: 500; text-align: left;
    color: var(--t-text); background: none; border: 0; border-radius: var(--radius-sm); cursor: pointer;
  }
  .mi:hover, .mi:focus-visible { background: var(--t-accent-soft); }
  .mi.danger { color: var(--t-danger); }
  @media (prefers-reduced-motion: no-preference) {
    .menu { animation: post-menu-in 0.2s ease-out; }
    .bulk { animation: bulk-in var(--dur-enter) var(--spring-soft) backwards; }
    .bulk-said { animation: post-menu-in var(--dur-enter) var(--ease) backwards; }
  }
  @keyframes bulk-in { from { opacity: 0; transform: translateY(10px); } }
  @keyframes post-menu-in { from { opacity: 0; transform: translateY(-4px); } }
</style>
