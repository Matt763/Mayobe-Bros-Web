<script lang="ts">
  // The pictures library of the first website (everyone who writes for it; the server refuses the rest): every picture the
  // website shows, by folder (article pictures, page pictures, category pictures, author photos). A search by file name, a grid
  // or a list, "Copy address" on every picture and a closer look in a dialog. Owner and admin may delete an article picture:
  // the server finds out what still uses it and says so instead of deleting. There is no upload here: a picture arrives with
  // its article, from the editor. A picture is loaded only from the website's own address (lib/library.ts thumbOf); any other
  // shows its file name. At most LIBRARY_PAGE pictures are on the page until "Show more".
  import { onMount, onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import { siteCms, safe } from '../lib/cms';
  import { siteNow } from '../lib/sites';
  import { me, posts, postRows } from '../lib/stores';
  import {
    LIBRARY_TEXT as T, LIBRARY_PAGE, FOLDER_NAME, FOLDER_HOLDS, asAssets, filterAssets, folderCount, thumbOf, addressOf, mayDelete, deleteFailure,
    type Asset, type Assets, type FolderId,
  } from '../lib/library';
  import { toast } from '../ui/toast';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();
  const site = siteNow();

  let lib = $state<Assets | null>(null);
  let loading = $state(true);
  let failure = $state('');
  let q = $state('');
  let folder = $state<FolderId | ''>('');
  let view = $state<'grid' | 'list'>('grid');
  let limit = $state(LIBRARY_PAGE);
  let broken = $state<Record<string, true>>({}); // pictures that did not load: they show their name
  let detail = $state<Asset | null>(null);
  let detailDlg: Dialog | undefined = $state();
  let asking = $state<Asset | null>(null);
  let used = $state<{ name: string; lines: string[] } | null>(null);
  let usedDlg: Dialog | undefined = $state();
  let busy = $state(false);
  let actionError = $state('');
  let say = $state('');
  let gone = false;
  onDestroy(() => {
    gone = true;
    lib = null;
  });

  const role = $derived(site?.role ?? $me?.role ?? null);
  const removes = $derived(role === 'owner' || role === 'admin');
  const found = $derived(lib ? filterAssets(lib.items, q, folder) : []);
  const shown = $derived(found.slice(0, limit));
  const cardId = (p: string) => `pic-${p.replace(/[^a-z0-9]/gi, '-')}`;
  const picture = (i: Asset): string | null => (broken[i.path] ? null : thumbOf(i));

  async function load() {
    loading = !lib;
    failure = '';
    const r = await safe(() => cms.call('assets.list', {}));
    if (gone) return;
    loading = false;
    const got = r.ok ? asAssets(r.data) : null;
    if (!got) {
      failure = r.ok || r.status !== 403 ? T.loadFailed : T.forbidden;
      return;
    }
    lib = got;
  }
  onMount(() => void load());

  function choose(f: FolderId | '') {
    folder = f;
    limit = LIBRARY_PAGE;
  }

  async function copy(i: Asset) {
    await cms.copyText(addressOf(i)).catch(() => {});
    if (gone) return;
    say = T.copied;
    toast(T.copied);
  }

  /** An article's title for the "still used" list: from the app's post list, read once when it is not there yet. */
  async function titles(): Promise<(slug: string) => string | null> {
    if (!get(postRows).length) await posts.load().catch(() => {});
    const rows = get(postRows);
    return (slug) => rows.find((r) => r.slug === slug && r.status !== 'draft')?.title || null;
  }

  async function remove() {
    const i = asking;
    asking = null;
    detail = null; // the closer look (when the question came from it) does not come back
    if (!i || busy || !lib) return;
    busy = true;
    actionError = '';
    const r = await safe(() => cms.call('assets.delete', { name: i.name }));
    if (gone) return;
    if (!r.ok) {
      const f = deleteFailure(r, r.error === 'in_use' ? await titles() : undefined);
      if (gone) return;
      busy = false;
      if (f.kind === 'in_use') return void (used = { name: i.name, lines: f.lines });
      if (f.kind !== 'gone') return void (actionError = f.message);
    }
    busy = false;
    say = T.deleted;
    toast(T.deleted);
    await load(); // the folders' counts are the server's
    if (gone) return;
    await tick();
    document.querySelector<HTMLElement>('.page h1')?.focus({ preventScroll: true });
  }
</script>

{#snippet thumb(i: Asset)}
  {@const src = picture(i)}
  {#if src}
    <img {src} alt="" loading="lazy" decoding="async" onerror={() => (broken[i.path] = true)} />
  {:else}
    <span class="ph-pic"><Icon name="image" size={20} /><span class="ph-name">{i.name}</span></span>
  {/if}
{/snippet}

<div class="lb" data-testid="library">
  <PageHeader title={T.title} subtitle={T.subtitle(site?.name ?? 'the website')} />

  <div class="bar">
    <label class="search">
      <span class="visually-hidden">{T.search}</span>
      <Icon name="search" size={16} />
      <input type="search" placeholder={T.search} bind:value={q} oninput={() => (limit = LIBRARY_PAGE)} maxlength="100" autocomplete="off" spellcheck="false" data-testid="lb-search" />
    </label>
    <div class="seg" role="group" aria-label="View">
      <button type="button" class="seg-btn" aria-pressed={view === 'grid'} onclick={() => (view = 'grid')}>Grid</button>
      <button type="button" class="seg-btn" aria-pressed={view === 'list'} onclick={() => (view = 'list')}>List</button>
    </div>
  </div>

  {#if lib}
    <div class="pills" role="group" aria-label="Folder" data-testid="lb-folders">
      <button type="button" class="pill" aria-pressed={folder === ''} onclick={() => choose('')}>{T.all}<span class="pn">{folderCount(lib, '').toLocaleString('en-US')}</span></button>
      {#each lib.folders as f (f.id)}
        <button type="button" class="pill" aria-pressed={folder === f.id} title={f.label} onclick={() => choose(f.id)} data-testid="lb-folder-{f.id}">{FOLDER_NAME[f.id]}<span class="pn">{f.count.toLocaleString('en-US')}</span></button>
      {/each}
    </div>
    <p class="facts">
      <span role="status" data-testid="lb-count">{T.shown(shown.length, found.length)}</span>
      {#if lib.more}<span data-testid="lb-first">{T.first(lib.max)}</span>{/if}
      {#if !removes}<span data-testid="lb-look-only">{T.lookOnly}</span>{/if}
    </p>
  {/if}

  <p class="visually-hidden" role="status" aria-live="polite" data-testid="lb-say">{say}</p>
  {#if actionError}<p class="form-error" role="alert" data-testid="lb-error">{actionError}</p>{/if}

  {#if loading}
    <p class="line" role="status"><Loader label="Loading pictures" size="sm" inline /></p>
  {:else if failure}
    <div class="fail" role="alert">
      <p class="line err">{failure}</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={load}>{T.retry}</Button></div>
    </div>
  {:else if lib && lib.items.length === 0}
    <section class="card empty" data-testid="lb-empty">
      <h2>{T.empty}</h2>
      <p class="muted">{T.emptyLine}</p>
    </section>
  {:else if found.length === 0}
    <p class="none" data-testid="lb-none">{T.none}</p>
  {:else if view === 'grid'}
    <ul class="grid" aria-label={T.title} data-testid="lb-grid">
      {#each shown as i (i.path)}
        <li class="pic" data-testid="lb-pic">
          <button type="button" class="open" id={cardId(i.path)} aria-haspopup="dialog" aria-label="Look at {i.name}" onclick={() => (detail = i)}>
            <span class="frame">{@render thumb(i)}</span>
            <span class="cap"><span class="cap-name">{i.name}</span><span class="cap-folder">{FOLDER_NAME[i.folder]}</span></span>
          </button>
          <span class="over">
            <Button size="sm" variant="secondary" icon="copy" aria-label="{T.copy} of {i.name}" onclick={() => copy(i)}>{T.copy}</Button>
            {#if mayDelete(role, i)}<Button size="sm" variant="secondary" icon="trash-2" disabled={busy} aria-label="{T.delete} {i.name}" onclick={() => (asking = i)}>{T.delete}</Button>{/if}
          </span>
        </li>
      {/each}
    </ul>
  {:else}
    <ul class="list card" aria-label={T.title} data-testid="lb-list">
      {#each shown as i (i.path)}
        <li class="lrow" data-testid="lb-pic">
          <button type="button" class="lopen" id={cardId(i.path)} aria-haspopup="dialog" aria-label="Look at {i.name}" onclick={() => (detail = i)}>
            <span class="mini">{@render thumb(i)}</span>
            <span class="lwhat"><span class="lname">{i.name}</span><span class="lpath">{FOLDER_HOLDS[i.folder]} · /{i.path}</span></span>
          </button>
          <span class="lacts">
            <Button size="sm" variant="ghost" icon="copy" aria-label="{T.copy} of {i.name}" onclick={() => copy(i)}>{T.copy}</Button>
            {#if mayDelete(role, i)}<Button size="sm" variant="ghost" icon="trash-2" disabled={busy} aria-label="{T.delete} {i.name}" onclick={() => (asking = i)} />{/if}
          </span>
        </li>
      {/each}
    </ul>
  {/if}
  {#if !loading && !failure && found.length > limit}
    <div class="more"><Button variant="secondary" onclick={() => (limit += LIBRARY_PAGE)} data-testid="lb-more">{T.more}</Button></div>
  {/if}
</div>

{#if detail && !asking}
  {@const d = detail}
  <Dialog bind:this={detailDlg} title={d.name} class="lb-detail" onCancel={() => (detail = null)}>
    <div class="big">{@render thumb(d)}</div>
    <dl class="meta">
      <div><dt>{T.file}</dt><dd>{d.name}</dd></div>
      <div><dt>{T.folder}</dt><dd>{FOLDER_HOLDS[d.folder]}</dd></div>
    </dl>
    <label class="addr-label" for="lb-addr">{T.address}</label>
    <div class="addr">
      <input id="lb-addr" type="text" readonly value={addressOf(d)} onfocus={(e) => e.currentTarget.select()} />
      <Button variant="secondary" icon="copy" onclick={() => copy(d)}>Copy</Button>
      {#if thumbOf(d)}<a class="open-link" href={thumbOf(d)} target="_blank" rel="noopener noreferrer"><Icon name="external-link" size={16} />{T.open}</a>{/if}
    </div>
    {#if removes && !d.canDelete}<p class="hint kept">{T.kept}</p>{/if}
    {#snippet actions()}
      {#if mayDelete(role, d)}<Button variant="danger" icon="trash-2" disabled={busy} onclick={() => (asking = d)}>{T.delete}</Button>{/if}
      <Button variant="secondary" onclick={() => { detailDlg?.close(false); detail = null; }}>Close</Button>
    {/snippet}
  </Dialog>
{/if}

{#if asking}
  <ConfirmDialog title={T.deleteTitle(asking.name)} text={T.deleteText} confirmLabel={T.delete} onConfirm={remove} onCancel={() => { asking = null; detail = null; }} />
{/if}

{#if used}
  <Dialog bind:this={usedDlg} title={T.usedTitle} class="lb-used" describedBy="lb-used-what" onCancel={() => (used = null)}>
    <div id="lb-used-what" data-testid="lb-used">
      <p class="used-name">{used.name}</p>
      <ul class="used-list">
        {#each used.lines as line (line)}<li>{line}</li>{/each}
      </ul>
      <p class="used-end">{T.usedEnd}</p>
    </div>
    {#snippet actions()}
      <Button variant="secondary" onclick={() => { usedDlg?.close(false); used = null; }}>Close</Button>
    {/snippet}
  </Dialog>
{/if}

<style>
  .lb { display: grid; gap: 1.25rem; min-width: 0; }
  .lb > :global(.ph) { margin-bottom: 0; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; }
  .search { position: relative; display: inline-flex; flex: 0 1 22rem; min-width: 12rem; color: var(--t-text-muted); }
  .search :global(svg) { position: absolute; left: 0.875rem; top: 50%; translate: 0 -50%; pointer-events: none; }
  .search input { width: 100%; min-height: 2.5rem; padding: 0 1rem 0 2.5rem; border: 1px solid var(--t-border); border-radius: 999px; background: var(--t-surface-strong); color: var(--t-text); font: inherit; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--radius-sm); border: 1px solid var(--t-hairline); }
  .seg-btn {
    min-height: 2rem; padding: 0.2rem 0.8rem; font: inherit; font-size: 0.875rem; white-space: nowrap; color: var(--t-text-muted); background: transparent; border: 0;
    border-radius: calc(var(--radius-sm) - 2px); cursor: pointer; transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  .seg-btn:hover { color: var(--t-text); background: var(--t-hover); }
  .seg-btn[aria-pressed='true'] { color: var(--t-text); background: var(--t-selected); font-weight: 500; }

  .pills { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .pill {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0.25rem 0.75rem; font: inherit; font-size: 0.9rem; font-weight: 500;
    color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); cursor: pointer;
  }
  .pill:hover { background: var(--t-accent-soft); }
  .pill[aria-pressed='true'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .pn { font-weight: 400; font-variant-numeric: tabular-nums; color: var(--t-text-muted); }
  .pill[aria-pressed='true'] .pn { color: inherit; }
  .facts { display: flex; flex-wrap: wrap; gap: 0.25rem 1.25rem; margin: -0.5rem 0 0; font-size: 0.875rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }

  .grid { list-style: none; margin: 0; padding: 0; display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr)); }
  .pic { position: relative; min-width: 0; border-radius: var(--radius); background: var(--t-surface); border: 1px solid var(--t-hairline); box-shadow: var(--shadow-rest); overflow: hidden; }
  .open { display: grid; width: 100%; padding: 0; border: 0; background: none; color: var(--t-text); font: inherit; text-align: left; cursor: pointer; }
  .open:focus-visible { outline-offset: -2px; }
  .frame { display: grid; place-items: center; aspect-ratio: 4 / 3; background: var(--t-hover); overflow: hidden; }
  .frame :global(img), .mini :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cap { display: grid; gap: 0.125rem; padding: 0.625rem 0.75rem 0.75rem; min-width: 0; }
  .cap-name { font-size: var(--fs-small); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cap-folder { font-size: var(--fs-caption); color: var(--t-text-muted); }
  .ph-pic { display: grid; justify-items: center; gap: 0.375rem; padding: 0.5rem; color: var(--t-text-muted); min-width: 0; max-width: 100%; }
  .ph-name { font-size: var(--fs-caption); overflow-wrap: anywhere; text-align: center; }
  /* the actions lie over the picture: there for a pointer over the card and for the keyboard inside it */
  .over { position: absolute; left: 0; right: 0; top: 0; display: flex; flex-wrap: wrap; justify-content: center; gap: 0.375rem; padding: 0.625rem 0.5rem; opacity: 0; visibility: hidden; }
  .pic:hover .over, .pic:focus-within .over { opacity: 1; visibility: visible; }
  /* over a picture a button is never see-through: its hover tint lies on the solid surface */
  .over :global(.ui-btn) { box-shadow: var(--shadow-raised); background-color: var(--t-surface-strong); }
  .over :global(.ui-btn:hover:not(:disabled)) { background-color: var(--t-surface-strong); background-image: linear-gradient(var(--t-hover), var(--t-hover)); }
  @media (hover: none) { .over { opacity: 1; visibility: visible; } }
  @media (prefers-reduced-motion: no-preference) {
    .over { transition: opacity var(--dur-fast) var(--ease); }
    .pic, .lrow { animation: lb-in var(--dur-enter) var(--ease) backwards; animation-delay: calc((min(sibling-index(), 12) - 1) * 18ms); }
  }
  @keyframes lb-in { from { opacity: 0; transform: translateY(6px); } }

  .lb .list.card { list-style: none; margin: 0; padding: 0.25rem 0; max-width: 60rem; }
  .lrow { display: flex; align-items: center; gap: 0.75rem; padding: 0.375rem 0.75rem; min-width: 0; }
  .lrow + .lrow { border-top: 1px solid var(--t-hairline); }
  .lopen { flex: 1 1 auto; display: flex; align-items: center; gap: 0.875rem; min-width: 0; padding: 0.25rem; border: 0; border-radius: var(--radius-sm); background: none; color: var(--t-text); font: inherit; text-align: left; cursor: pointer; }
  .lopen:hover { background: var(--t-hover); }
  .mini { flex: none; display: grid; place-items: center; width: 4rem; height: 3rem; border-radius: calc(var(--radius-sm) - 2px); background: var(--t-hover); overflow: hidden; }
  .mini :global(.ph-name) { display: none; }
  .lwhat { display: grid; gap: 0.125rem; min-width: 0; }
  .lname { font-weight: 500; overflow-wrap: anywhere; }
  .lpath { font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .lacts { flex: none; display: inline-flex; align-items: center; gap: 0.25rem; }
  .lacts :global(.ui-btn) { min-height: 2.5rem; min-width: 2.5rem; }
  .more { display: flex; justify-content: center; }

  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .empty { display: grid; gap: 0.5rem; justify-items: start; max-width: 56rem; }
  .empty h2 { margin: 0; }
  .none { margin: 0; font-weight: 500; }

  :global(.lb-detail), :global(.lb-used) { width: min(34rem, calc(100vw - 2rem)); }
  .big { display: grid; place-items: center; min-height: 8rem; max-height: 40vh; margin-bottom: 1rem; border-radius: var(--radius-sm); background: var(--t-hover); overflow: hidden; }
  .big :global(img) { max-width: 100%; max-height: 40vh; object-fit: contain; display: block; }
  .meta { display: grid; gap: 0.375rem; margin: 0 0 1rem; }
  .meta div { display: grid; grid-template-columns: 6rem minmax(0, 1fr); gap: 0.75rem; }
  .meta dt { font-size: 0.875rem; color: var(--t-text-muted); }
  .meta dd { margin: 0; font-size: 0.875rem; overflow-wrap: anywhere; }
  .addr-label { display: block; margin-bottom: 0.5rem; font-size: 0.875rem; font-weight: 500; }
  .addr { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  /* the whole address on a line of its own, Copy and Open under it */
  .addr input { flex: 1 1 100%; width: auto; min-width: 0; font-size: var(--fs-small); }
  .open-link { display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.5rem; padding: 0 0.75rem; border-radius: var(--radius-sm); color: var(--link); font-weight: 500; text-decoration: none; }
  .open-link:hover { background: var(--t-hover); }
  .kept { margin-top: 0.75rem; }
  .used-name { margin: 0 0 0.75rem; font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .used-list { margin: 0 0 0.75rem; padding-left: 1.25rem; display: grid; gap: 0.375rem; overflow-wrap: anywhere; }
  .used-end { margin: 0; color: var(--t-text-muted); font-size: 0.875rem; }
  @media (prefers-reduced-motion: reduce) { .seg-btn { transition: none; } }
</style>
