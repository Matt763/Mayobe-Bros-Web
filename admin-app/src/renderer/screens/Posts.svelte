<script lang="ts">
  // Posts: every live post and every draft this person may see (GET /v1/posts), with filters (published, drafts,
  // mine), a search, and category and label filters. Results and past-papers posts are read-only rows. A row opens the
  // editor (its open draft, or a new draft of the live post); "New post" opens an empty editor, and the server
  // draft is made only at the first change (a new post left untouched leaves nothing behind).
  // Owner and admin also get Unpublish and Delete on published rows (a question naming the post first), then the
  // site's build (BuildStatus) until the change is live.
  import { onMount, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { me } from '../lib/stores';
  import { asRows, asSite, asDraft, filterPosts, newestFirst, today, STATUS_TEXT, type PostRow, type Site, type Show } from '../lib/posts';
  import Editor from './Editor.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import { PUBLISH_TEXT, asPublished, removeProblem } from '../lib/publish';

  const PAGE = 50;
  let rows = $state<PostRow[]>([]);
  let site = $state<Site | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let actionError = $state('');
  let busy = $state(false);
  let openId = $state<string | null>(null);
  // "New post": the editor with no draft yet (made at the first change)
  let fresh = $state<Record<string, unknown> | null>(null);

  let show = $state<Show>('all');
  let q = $state('');
  let category = $state('');
  let label = $state('');
  let limit = $state(PAGE);

  const myName = $derived($me?.profile?.name ?? $me?.name ?? '');
  const canRemove = $derived($me?.role === 'owner' || $me?.role === 'admin');

  // ---------- unpublish and delete ----------
  type Kind = 'unpublish' | 'delete';
  let asking = $state<{ kind: Kind; row: PostRow } | null>(null);
  let removed = $state<{ kind: Kind; commit: string; title: string } | null>(null);

  async function remove(kind: Kind, row: PostRow) {
    asking = null;
    if (busy) return;
    busy = true;
    actionError = '';
    const r = await safe(() => (kind === 'unpublish' ? cms.call('posts.unpublish', { slug: row.slug }, {}) : cms.call('posts.delete', { slug: row.slug }, {})));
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
  const shown = $derived(filterPosts(rows, { show, q, category, label }, myName));
  const catName = (slug: string | null) => site?.categories.find((c) => c.slug === slug)?.name ?? slug ?? '';
  const labelName = (cat: string | null, slug: string | null) =>
    site?.categories.find((c) => c.slug === cat)?.labels?.find((l) => l.slug === slug)?.name ?? slug ?? '';

  async function load() {
    loading = true;
    loadError = '';
    const [p, s] = await Promise.all([safe(() => cms.call('posts.list')), safe(() => cms.call('site'))]);
    loading = false;
    if (!p.ok || !s.ok) {
      loadError = 'Posts could not be loaded. Check the connection and try again.';
      return;
    }
    rows = newestFirst(asRows(p.data));
    site = asSite(s.data);
  }

  onMount(() => {
    void load();
  });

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
    busy = true;
    const r = await safe(() => cms.call('drafts.create', {}, { fromLive: row.slug }));
    busy = false;
    if (r.ok) {
      const d = asDraft(r.data);
      if (d) openId = d.id;
    } else if (r.status === 409 && typeof r.draftId === 'string') {
      openId = r.draftId;
    } else if (r.status === 409) {
      actionError = 'Someone else is editing this post.';
    } else {
      actionError = 'The post could not be opened. Try again.';
    }
    if (openId) await focusHeading();
  }

  async function newPost() {
    if (busy) return;
    actionError = '';
    fresh = { date: today(), ...(myName ? { author: myName } : {}) };
    await focusHeading();
  }

  async function closeEditor() {
    openId = null;
    fresh = null;
    await load();
    await focusHeading();
  }
</script>

{#if asking}
  <ConfirmDialog title={asking.kind === 'unpublish' ? PUBLISH_TEXT.unpublishTitle(asking.row.title || asking.row.slug) : PUBLISH_TEXT.deleteTitle(asking.row.title || asking.row.slug)}
    text={asking.kind === 'unpublish' ? PUBLISH_TEXT.unpublishText : PUBLISH_TEXT.deleteText}
    confirmLabel={asking.kind === 'unpublish' ? 'Unpublish' : 'Delete'}
    onConfirm={() => asking && remove(asking.kind, asking.row)} onCancel={() => (asking = null)} />
{/if}

{#if removed}
  <div class="content">
    <div class="head">
      <h1 tabindex="-1">Posts</h1>
      <button type="button" class="btn btn-secondary" onclick={backFromBuild}>All posts</button>
    </div>
    <BuildStatus commit={removed.commit} title={removed.title} kind={removed.kind} />
  </div>
{:else if (openId || fresh) && site}
  <Editor draftId={openId} fresh={fresh ?? {}} {site} posts={rows} onClose={closeEditor} />
{:else}
  <div class="content" id="posts">
    <div class="head">
      <div>
        <h1 tabindex="-1">Posts</h1>
        <p class="lead">Every published post and every draft you may open.</p>
      </div>
      <button type="button" class="btn btn-primary" onclick={newPost} disabled={busy || !site}>New post</button>
    </div>

    {#if actionError}<p class="form-error" role="alert">{actionError}</p>{/if}

    <div class="filters" role="search" aria-label="Filter posts">
      <div class="field">
        <label for="pf-q">Search posts</label>
        <input id="pf-q" type="text" bind:value={q} oninput={() => (limit = PAGE)} autocomplete="off" />
      </div>
      <div class="field">
        <label for="pf-show">Show</label>
        <select id="pf-show" bind:value={show} onchange={() => (limit = PAGE)}>
          <option value="all">All</option>
          <option value="published">Published</option>
          <option value="drafts">Drafts</option>
          <option value="mine">Mine</option>
        </select>
      </div>
      <div class="field">
        <label for="pf-cat">Category</label>
        <select id="pf-cat" bind:value={category} onchange={() => { label = ''; limit = PAGE; }}>
          <option value="">All categories</option>
          {#each site?.categories ?? [] as c (c.slug)}<option value={c.slug}>{c.name}</option>{/each}
        </select>
      </div>
      <div class="field">
        <label for="pf-label">Label</label>
        <select id="pf-label" bind:value={label} disabled={!labels.length} onchange={() => (limit = PAGE)}>
          <option value="">All labels</option>
          {#each labels as l (l.slug)}<option value={l.slug}>{l.name}</option>{/each}
        </select>
      </div>
    </div>

    {#if loading}
      <p class="muted" role="status">Loading posts</p>
    {:else if loadError}
      <p class="form-error" role="alert">{loadError}</p>
      <button type="button" class="btn btn-secondary" onclick={load}>Try again</button>
    {:else}
      <p class="muted" role="status">{shown.length === 1 ? '1 post' : `${shown.length} posts`}</p>
      {#if shown.length === 0}
        <p>No posts match.</p>
      {:else}
        <div class="card list">
          <table class="table" aria-label="Posts">
            <thead>
              <tr><th scope="col">Title</th><th scope="col">Status</th><th scope="col">Category</th><th scope="col">Date</th><th scope="col">Author</th>{#if canRemove}<th scope="col"><span class="visually-hidden">Actions</span></th>{/if}</tr>
            </thead>
            <tbody>
              {#each shown.slice(0, limit) as r (r.slug + (r.draftId ?? ''))}
                <tr>
                  <td>
                    {#if r.readOnly}
                      <span class="title">{r.title || r.slug}</span>
                      <span class="tag ro">Read only</span>
                    {:else}
                      <button type="button" class="link-btn title" onclick={() => open(r)} disabled={busy}>{r.title || r.slug || 'Untitled post'}</button>
                    {/if}
                    <span class="slug">{r.slug}</span>
                  </td>
                  <td><span class="tag" class:draft={r.status !== 'live'}>{STATUS_TEXT[r.status]}</span></td>
                  <td>{catName(r.category)}{#if r.label}<span class="sub">{labelName(r.category, r.label)}</span>{/if}</td>
                  <td class="nowrap">{r.date ?? ''}</td>
                  <td>{#if r.author}{r.author}{:else}<span aria-hidden="true">—</span><span class="visually-hidden"> Not listed</span>{/if}</td>
                  {#if canRemove}
                    <td class="actions">
                      {#if r.status !== 'draft' && !r.readOnly}
                        <button type="button" class="btn btn-secondary btn-sm" disabled={busy} aria-label="Unpublish {r.title || r.slug}"
                          onclick={() => (asking = { kind: 'unpublish', row: r })}>Unpublish</button>
                        <button type="button" class="btn btn-secondary btn-sm danger" disabled={busy} aria-label="Delete {r.title || r.slug}"
                          onclick={() => (asking = { kind: 'delete', row: r })}>Delete</button>
                      {/if}
                    </td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if shown.length > limit}
          <button type="button" class="btn btn-secondary more" onclick={() => (limit += PAGE)}>Show more</button>
        {/if}
      {/if}
    {/if}
  </div>
{/if}

<style>
  .content { max-width: 72rem; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; }
  .head .lead { margin-bottom: 1rem; }
  .filters { display: grid; grid-template-columns: minmax(12rem, 2fr) repeat(3, minmax(9rem, 1fr)); gap: 0 1rem; align-items: end; }
  .filters select { width: 100%; }
  .list { padding: 0; overflow: hidden; }
  .title { font-weight: 600; text-align: left; color: var(--text); }
  button.title { color: var(--link); }
  .slug, .sub { display: block; font-size: 0.8125rem; color: var(--text-3); overflow-wrap: anywhere; }
  .tag.draft { background: var(--soft); color: var(--text); }
  .tag.ro { margin-left: 0.4rem; }
  .more { margin-top: 1rem; }
  .actions { white-space: nowrap; text-align: right; }
  .actions .btn + .btn { margin-left: 0.35rem; }
  .danger { color: var(--err); }
</style>
