<script lang="ts">
  // The pictures library of a website of the "wildlife" kind (owner and admin; the server refuses everyone else and the menu
  // does not offer it): the files its articles show as /media/inline/<name>. A search by file name, a grid or a list, "Copy
  // address" (what an article's picture needs) and "Delete" on every picture, a closer look in a dialog, and "Add picture":
  // the chosen file is made a WebP here (lib/picture.ts: no camera data inside), named, and added in one commit.
  // A picture is loaded only from the website's own address (lib/wildlife.ts PICTURE_ORIGINS); any other shows its name.
  import { onMount, onDestroy, tick } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { siteNow } from '../lib/sites';
  import { toWebp, dataUrlOf, convertErrorOf, PICTURE_TEXT } from '../lib/picture';
  import {
    MEDIA_TEXT as T, LIBRARY_MAX, LIBRARY_SIDE, LIBRARY_MIN_WIDTH, SOURCE_MAX, asLibrary, asUploaded, filterMedia, thumbOf, inlinePath, nameFromFile, freeName,
    nameProblem, sizeLine, uploadFailure, deleteFailure, type MediaItem,
  } from '../lib/wildMedia';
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

  let items = $state<MediaItem[]>([]);
  let max = $state(LIBRARY_MAX);
  let loading = $state(true);
  let failure = $state('');
  let q = $state('');
  let view = $state<'grid' | 'list'>('grid');
  let broken = $state<Record<string, true>>({}); // pictures that did not load: they show their name
  let detail = $state<MediaItem | null>(null);
  let detailDlg: Dialog | undefined = $state();
  let asking = $state<MediaItem | null>(null);
  let busy = $state(false);
  let actionError = $state('');
  let say = $state('');
  let gone = false;
  onDestroy(() => {
    gone = true;
    items = [];
    pending = null;
  });

  // "Add picture"
  let fileInput: HTMLInputElement | undefined = $state();
  let converting = $state(false);
  let pending = $state<{ blob: Blob; preview: string; width: number; height: number } | null>(null);
  let name = $state('');
  let addError = $state('');
  let uploading = $state(false);
  let addDlg: Dialog | undefined = $state();

  const shown = $derived(filterMedia(items, q));
  const taken = $derived(new Set(items.map((i) => i.name)));
  const nameTrouble = $derived(pending ? nameProblem(name, taken) : '');
  const cardId = (n: string) => `pic-${n.replace(/[^a-z0-9]/g, '-')}`;
  const picture = (i: MediaItem): string | null => (broken[i.name] ? null : thumbOf(i));

  async function load() {
    loading = items.length === 0;
    failure = '';
    const r = await safe(() => cms.call('library.list'));
    if (gone) return;
    loading = false;
    const lib = r.ok ? asLibrary(r.data) : null;
    if (!lib) {
      failure = r.ok || r.status !== 403 ? T.loadFailed : 'Your role cannot open the pictures.';
      return;
    }
    items = lib.items;
    max = lib.max;
  }
  onMount(() => void load());

  async function copy(i: MediaItem) {
    await cms.copyText(inlinePath(i.name)).catch(() => {});
    if (gone) return;
    say = T.copied;
    toast(T.copied);
  }

  async function remove() {
    const i = asking;
    asking = null;
    detail = null; // the closer look (when the question came from it) does not come back
    if (!i || busy) return;
    busy = true;
    actionError = '';
    const r = await safe(() => cms.call('library.delete', { name: i.name }));
    if (gone) return;
    busy = false;
    if (!r.ok) {
      const f = deleteFailure(r);
      if (!f.gone) {
        actionError = f.message;
        return;
      }
    }
    items = items.filter((x) => x.name !== i.name);
    say = T.deleted;
    toast(T.deleted);
    await tick();
    document.querySelector<HTMLElement>('.page h1')?.focus({ preventScroll: true });
  }

  async function choose(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || converting) return;
    actionError = '';
    if (file.size > SOURCE_MAX) return void (actionError = PICTURE_TEXT.fileTooBig);
    converting = true;
    try {
      const made = await toWebp(file, { maxSide: LIBRARY_SIDE, maxBytes: max, minWidth: LIBRARY_MIN_WIDTH });
      const preview = await dataUrlOf(made.blob);
      if (gone) return;
      name = freeName(nameFromFile(file.name), taken);
      addError = '';
      pending = { blob: made.blob, preview, width: made.width, height: made.height };
    } catch (err) {
      if (!gone) actionError = convertErrorOf(err);
    } finally {
      converting = false;
    }
  }

  async function upload() {
    if (!pending || uploading || nameTrouble) return;
    uploading = true;
    addError = '';
    const bytes = new Uint8Array(await pending.blob.arrayBuffer());
    const r = await safe(() => cms.call('library.put', { name }, bytes));
    if (gone) return;
    uploading = false;
    if (!r.ok) return void (addError = uploadFailure(r, max));
    const added = asUploaded(r.data) ?? { name, path: inlinePath(name), url: '', oid: '' };
    items = [...items.filter((x) => x.name !== added.name), added].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    q = ''; // the new picture is on show, whatever was searched for
    addDlg?.close(false);
    pending = null;
    say = T.added;
    toast(T.added);
    await tick();
    const card = document.getElementById(cardId(added.name));
    card?.scrollIntoView({ block: 'nearest' });
    card?.focus({ preventScroll: true });
  }
</script>

{#snippet thumb(i: MediaItem)}
  {@const src = picture(i)}
  {#if src}
    <img {src} alt="" loading="lazy" decoding="async" onerror={() => (broken[i.name] = true)} />
  {:else}
    <span class="ph-pic"><Icon name="image" size={20} /><span class="ph-name">{i.name}</span></span>
  {/if}
{/snippet}

<div class="wm" data-testid="wild-media">
  <PageHeader title={T.title} subtitle={T.subtitle(site?.name ?? 'the website')}>
    {#snippet actions()}
      <input bind:this={fileInput} type="file" accept="image/jpeg,image/png,image/webp" class="visually-hidden" tabindex="-1" aria-hidden="true" onchange={choose} data-testid="wm-file" />
      <Button variant="primary" icon="image-plus" disabled={converting || loading} onclick={() => fileInput?.click()} data-testid="wm-add">{T.add}</Button>
    {/snippet}
  </PageHeader>

  <div class="bar">
    <label class="search">
      <span class="visually-hidden">{T.search}</span>
      <Icon name="search" size={16} />
      <input type="search" placeholder={T.search} bind:value={q} maxlength="100" autocomplete="off" spellcheck="false" data-testid="wm-search" />
    </label>
    <span class="muted" role="status" data-testid="wm-count">{loading ? '' : T.count(shown.length)}</span>
    <div class="seg" role="group" aria-label="View">
      <button type="button" class="seg-btn" aria-pressed={view === 'grid'} onclick={() => (view = 'grid')}>Grid</button>
      <button type="button" class="seg-btn" aria-pressed={view === 'list'} onclick={() => (view = 'list')}>List</button>
    </div>
  </div>

  <p class="visually-hidden" role="status" aria-live="polite" data-testid="wm-say">{say}</p>
  {#if converting}<p class="line" role="status"><Loader label={T.converting} size="sm" inline /></p>{/if}
  {#if actionError}<p class="form-error" role="alert" data-testid="wm-error">{actionError}</p>{/if}

  {#if loading}
    <p class="line" role="status"><Loader label="Loading pictures" size="sm" inline /></p>
  {:else if failure}
    <div class="fail" role="alert">
      <p class="line err">{failure}</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={load}>{T.retry}</Button></div>
    </div>
  {:else if items.length === 0}
    <section class="card empty" data-testid="wm-empty">
      <h2>{T.empty}</h2>
      <p class="muted">{T.emptyLine}</p>
    </section>
  {:else if shown.length === 0}
    <p class="none" data-testid="wm-none">{T.none}</p>
  {:else if view === 'grid'}
    <ul class="grid" aria-label={T.title} data-testid="wm-grid">
      {#each shown as i (i.name)}
        <li class="pic" data-testid="wm-pic">
          <button type="button" class="open" id={cardId(i.name)} aria-haspopup="dialog" aria-label="Look at {i.name}" onclick={() => (detail = i)}>
            <span class="frame">{@render thumb(i)}</span>
            <span class="cap">{i.name}</span>
          </button>
          <span class="over">
            <Button size="sm" variant="secondary" icon="copy" aria-label="{T.copy} of {i.name}" onclick={() => copy(i)}>{T.copy}</Button>
            <Button size="sm" variant="secondary" icon="trash-2" disabled={busy} aria-label="{T.delete} {i.name}" onclick={() => (asking = i)}>{T.delete}</Button>
          </span>
        </li>
      {/each}
    </ul>
  {:else}
    <ul class="list card" aria-label={T.title} data-testid="wm-list">
      {#each shown as i (i.name)}
        <li class="lrow" data-testid="wm-pic">
          <button type="button" class="lopen" id={cardId(i.name)} aria-haspopup="dialog" aria-label="Look at {i.name}" onclick={() => (detail = i)}>
            <span class="mini">{@render thumb(i)}</span>
            <span class="lwhat"><span class="lname">{i.name}</span><span class="lpath">{inlinePath(i.name)}</span></span>
          </button>
          <span class="lacts">
            <Button size="sm" variant="ghost" icon="copy" aria-label="{T.copy} of {i.name}" onclick={() => copy(i)}>{T.copy}</Button>
            <Button size="sm" variant="ghost" icon="trash-2" disabled={busy} aria-label="{T.delete} {i.name}" onclick={() => (asking = i)} />
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if detail && !asking}
  {@const d = detail}
  <Dialog bind:this={detailDlg} title={d.name} class="wm-detail" onCancel={() => (detail = null)}>
    <div class="big">{@render thumb(d)}</div>
    <label class="addr-label" for="wm-addr">{T.addressLabel}</label>
    <div class="addr">
      <input id="wm-addr" type="text" readonly value={inlinePath(d.name)} onfocus={(e) => e.currentTarget.select()} />
      <Button variant="secondary" icon="copy" onclick={() => copy(d)}>Copy</Button>
      {#if thumbOf(d)}<a class="open-link" href={thumbOf(d)} target="_blank" rel="noopener noreferrer"><Icon name="external-link" size={16} />{T.open}</a>{/if}
    </div>
    {#snippet actions()}
      <Button variant="danger" icon="trash-2" disabled={busy} onclick={() => (asking = d)}>{T.delete}</Button>
      <Button variant="secondary" onclick={() => { detailDlg?.close(false); detail = null; }}>Close</Button>
    {/snippet}
  </Dialog>
{/if}

{#if asking}
  <ConfirmDialog title={T.deleteTitle(asking.name)} text={T.deleteText} confirmLabel={T.delete} onConfirm={remove} onCancel={() => { asking = null; detail = null; }} />
{/if}

{#if pending}
  <Dialog bind:this={addDlg} title={T.add} class="wm-add" onCancel={() => (pending = null)} canCancel={() => !uploading}>
    <div class="big"><img src={pending.preview} alt="Preview, as it will be added" /></div>
    <p class="facts" data-testid="wm-size">{pending.width} × {pending.height} px · {sizeLine(pending.blob.size, max)}</p>
    <div class="field">
      <label for="wm-name">{T.nameLabel}</label>
      <input id="wm-name" type="text" spellcheck="false" autocomplete="off" maxlength="100" bind:value={name} disabled={uploading}
        aria-invalid={nameTrouble ? 'true' : undefined} aria-describedby="wm-name-h"
        onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void upload(); } }} />
      <p class="hint" id="wm-name-h">{T.nameHint}</p>
      {#if nameTrouble}<p class="field-error">{nameTrouble}</p>{/if}
    </div>
    {#if addError}<p class="field-error" role="alert" data-testid="wm-add-error">{addError}</p>{/if}
    {#snippet actions()}
      <Button variant="secondary" disabled={uploading} onclick={() => addDlg?.close(true)}>Cancel</Button>
      <Button variant="primary" icon="upload" disabled={uploading || !!nameTrouble} onclick={upload} data-testid="wm-upload">{uploading ? T.uploading : T.upload}</Button>
    {/snippet}
  </Dialog>
{/if}

<style>
  .wm { display: grid; gap: 1.25rem; min-width: 0; }
  .wm > :global(.ph) { margin-bottom: 0; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem 1rem; }
  .search { position: relative; display: inline-flex; flex: 0 1 20rem; min-width: 12rem; color: var(--t-text-muted); }
  .search :global(svg) { position: absolute; left: 0.875rem; top: 50%; translate: 0 -50%; pointer-events: none; }
  .search input { width: 100%; min-height: 2.5rem; padding: 0 1rem 0 2.5rem; border: 1px solid var(--t-border); border-radius: 999px; background: var(--t-surface-strong); color: var(--t-text); font: inherit; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .bar .muted { margin-right: auto; font-variant-numeric: tabular-nums; }
  .seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--radius-sm); border: 1px solid var(--t-hairline); }
  .seg-btn {
    min-height: 2rem; padding: 0.2rem 0.8rem; font: inherit; font-size: 0.875rem; white-space: nowrap; color: var(--t-text-muted); background: transparent; border: 0;
    border-radius: calc(var(--radius-sm) - 2px); cursor: pointer; transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  }
  .seg-btn:hover { color: var(--t-text); background: var(--t-hover); }
  .seg-btn[aria-pressed='true'] { color: var(--t-text); background: var(--t-selected); font-weight: 500; }

  .grid { list-style: none; margin: 0; padding: 0; display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr)); }
  .pic { position: relative; min-width: 0; border-radius: var(--radius); background: var(--t-surface); border: 1px solid var(--t-hairline); box-shadow: var(--shadow-rest); overflow: hidden; }
  .open { display: grid; width: 100%; padding: 0; border: 0; background: none; color: var(--t-text); font: inherit; text-align: left; cursor: pointer; }
  .open:focus-visible { outline-offset: -2px; }
  .frame { display: grid; place-items: center; aspect-ratio: 4 / 3; background: var(--t-hover); overflow: hidden; }
  .frame :global(img), .mini :global(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cap { padding: 0.625rem 0.75rem 0.75rem; font-size: var(--fs-small); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ph-pic { display: grid; justify-items: center; gap: 0.375rem; padding: 0.5rem; color: var(--t-text-muted); min-width: 0; max-width: 100%; }
  .ph-name { font-size: var(--fs-caption); overflow-wrap: anywhere; text-align: center; }
  /* the two actions lie over the picture: there for a pointer over the card and for the keyboard inside it */
  .over { position: absolute; left: 0; right: 0; top: 0; display: flex; flex-wrap: wrap; justify-content: center; gap: 0.375rem; padding: 0.625rem 0.5rem; opacity: 0; visibility: hidden; }
  .pic:hover .over, .pic:focus-within .over { opacity: 1; visibility: visible; }
  /* over a picture a button is never see-through: its hover tint lies on the solid surface */
  .over :global(.ui-btn) { box-shadow: var(--shadow-raised); background-color: var(--t-surface-strong); }
  .over :global(.ui-btn:hover:not(:disabled)) { background-color: var(--t-surface-strong); background-image: linear-gradient(var(--t-hover), var(--t-hover)); }
  @media (hover: none) { .over { opacity: 1; visibility: visible; } }
  @media (prefers-reduced-motion: no-preference) {
    .over { transition: opacity var(--dur-fast) var(--ease); }
    .pic, .lrow { animation: wm-in var(--dur-enter) var(--ease) backwards; animation-delay: calc((min(sibling-index(), 12) - 1) * 18ms); }
  }
  @keyframes wm-in { from { opacity: 0; transform: translateY(6px); } }

  .wm .list.card { list-style: none; margin: 0; padding: 0.25rem 0; max-width: 56rem; }
  .lrow { display: flex; align-items: center; gap: 0.75rem; padding: 0.375rem 0.75rem 0.375rem 0.75rem; min-width: 0; }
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

  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .empty { display: grid; gap: 0.5rem; justify-items: start; max-width: 56rem; }
  .empty h2 { margin: 0; }
  .none { margin: 0; font-weight: 500; }

  :global(.wm-detail), :global(.wm-add) { width: min(34rem, calc(100vw - 2rem)); }
  .big { display: grid; place-items: center; min-height: 8rem; max-height: 45vh; margin-bottom: 1rem; border-radius: var(--radius-sm); background: var(--t-hover); overflow: hidden; }
  .big :global(img) { max-width: 100%; max-height: 45vh; object-fit: contain; display: block; }
  .addr-label { display: block; margin-bottom: 0.5rem; font-size: 0.875rem; font-weight: 500; }
  .addr { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  .addr input { flex: 1 1 14rem; width: auto; min-width: 0; font-family: var(--font-mono); font-size: var(--fs-small); }
  .open-link { display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.5rem; padding: 0 0.75rem; border-radius: var(--radius-sm); color: var(--link); font-weight: 500; text-decoration: none; }
  .open-link:hover { background: var(--t-hover); }
  .facts { margin: 0 0 1rem; font-size: 0.875rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  @media (prefers-reduced-motion: reduce) { .seg-btn { transition: none; } }
</style>
